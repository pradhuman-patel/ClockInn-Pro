from typing import List, Optional
from uuid import UUID
from urllib.parse import quote
from datetime import date
from fastapi import APIRouter, Depends, HTTPException, status, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy import select, and_

from app.core.dependencies import get_db, require_permission
from app.core.error_handling import handle_endpoint_errors, parse_uuid
from app.models.user import User
from app.models.payroll import PayrollRun, PayrollLineItem, PayrollStatus, PayrollType
from app.schemas.payroll import (
    DraftPaymentMethod,
    DraftHoursUpdate,
    DraftVacation,
    SalaryOverride,
    PayrollGenerateRequest,
    PayrollRunResponse,
    PayrollRunSummaryResponse,
    PayrollLineItemResponse,
    PayrollFinalizeRequest,
    PayrollVoidRequest,
    EmployeePayrollResponse,
    PayrollReviewPreviewResponse,
    PayrollReviewRequest,
    PayrollReviewHoursUpdate,
)
from app.services.payroll_service import (
    generate_payroll_run,
    manual_cash_review,
    reprice_draft_hours,
    finalized_vacation_usage,
    vacation_details,
    get_payroll_run,
    list_payroll_runs,
    finalize_payroll_run,
    void_payroll_run,
    delete_payroll_run,
    get_company_settings,
    sum_rooms_cleaned_from_line_items,
)
from app.services.payroll_schedule_service import pay_date_for_run
from app.services.export_service import (
    generate_payroll_excel,
    render_payroll_report_pdf,
)
from app.models.company import Company
import uuid

router = APIRouter()


async def _company_settings_for(db: AsyncSession, company_id, company=None) -> dict:
    if company is None:
        result = await db.execute(select(Company).where(Company.id == company_id))
        company = result.scalar_one_or_none()
    return get_company_settings(company) if company else {}


@router.get("/admin/payroll/schedule")
@handle_endpoint_errors(operation_name="get_payroll_schedule")
async def get_payroll_schedule_endpoint(
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Return next pay date, generate window, and suggested period for this company."""
    from app.models.company import Company
    from app.services.payroll_reminder_service import get_schedule_for_company

    result = await db.execute(select(Company).where(Company.id == current_user.company_id))
    company = result.scalar_one_or_none()
    if not company:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Company not found")
    return await get_schedule_for_company(db, company)


@router.get("/admin/payroll/review-preview", response_model=PayrollReviewPreviewResponse)
@handle_endpoint_errors(operation_name="payroll_review_preview")
async def payroll_review_preview_endpoint(
    payroll_type: PayrollType = Query(...),
    start_date: date = Query(...),
    include_inactive: bool = Query(False),
    bypass_schedule: bool = Query(False),
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Employees + time entries for a pay period (review before generate)."""
    request = PayrollReviewRequest(
        payroll_type=payroll_type, start_date=start_date, include_inactive=include_inactive,
        bypass_schedule=bypass_schedule,
    )
    return await _review_preview(request, current_user, db)


@router.post("/admin/payroll/review-preview", response_model=PayrollReviewPreviewResponse)
@handle_endpoint_errors(operation_name="recalculate_payroll_review")
async def recalculate_payroll_review(
    request: PayrollReviewRequest,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Recalculate edited hours without changing closed punches or creating a run."""
    return await _review_preview(request, current_user, db)


async def _review_preview(request, current_user, db):
    from app.services.payroll_review_service import build_payroll_review_preview

    result = await db.execute(select(Company).where(Company.id == current_user.company_id))
    company = result.scalar_one_or_none()
    if not company:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Company not found")
    return await build_payroll_review_preview(
        db,
        company,
        request.payroll_type,
        request.start_date,
        request.include_inactive,
        bypass_schedule=request.bypass_schedule,
        entry_hour_overrides={str(key): value for key, value in request.entry_hour_overrides.items()},
    )


@router.put("/admin/payroll/review-entries/{entry_id}/hours")
@handle_endpoint_errors(operation_name="payroll_review_update_hours")
async def payroll_review_update_hours_endpoint(
    entry_id: UUID,
    body: PayrollReviewHoursUpdate,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Adjust a time entry's paid hours during payroll review (updates clock-out)."""
    from app.models.company import Company
    from app.models.time_entry import TimeEntry
    from app.schemas.time_entry import TimeEntryEdit
    from app.services.company_service import get_company_settings
    from app.services.payroll_review_service import clock_out_for_paid_hours
    from app.services.time_entry_service import edit_time_entry

    result = await db.execute(select(Company).where(Company.id == current_user.company_id))
    company = result.scalar_one_or_none()
    if not company:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Company not found")
    settings = get_company_settings(company)

    entry_result = await db.execute(
        select(TimeEntry).where(
            and_(
                TimeEntry.id == entry_id,
                TimeEntry.company_id == current_user.company_id,
            )
        )
    )
    entry = entry_result.scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Time entry not found")
    if not entry.clock_in_at:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Entry has no clock-in")

    break_minutes = body.break_minutes if body.break_minutes is not None else (entry.break_minutes or 0)
    new_clock_out = clock_out_for_paid_hours(
        entry.clock_in_at,
        body.hours,
        break_minutes,
        bool(settings.get("breaks_paid")),
    )
    updated = await edit_time_entry(
        db,
        entry_id,
        current_user.company_id,
        current_user.id,
        TimeEntryEdit(
            clock_out_at=new_clock_out,
            break_minutes=break_minutes,
            edit_reason=body.edit_reason,
        ),
    )
    return {
        "id": str(updated.id),
        "clock_in_at": updated.clock_in_at.isoformat() if updated.clock_in_at else None,
        "clock_out_at": updated.clock_out_at.isoformat() if updated.clock_out_at else None,
        "break_minutes": updated.break_minutes or 0,
        "hours": body.hours,
    }


@router.post("/admin/payroll/runs/generate", response_model=PayrollRunResponse, status_code=status.HTTP_201_CREATED)
@handle_endpoint_errors(operation_name="generate_payroll")
async def generate_payroll_endpoint(
    request: PayrollGenerateRequest,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Generate a new payroll run (admin only)."""
    payroll_run = await generate_payroll_run(
        db,
        current_user.company_id,
        request.payroll_type,
        request.start_date,
        current_user.id,
        request.include_inactive,
        request.employee_ids,
        allow_duplicate=False,
        entry_hour_overrides=request.entry_hour_overrides,
        bypass_schedule=request.bypass_schedule,
        room_count_overrides=request.room_count_overrides,
        vacation_by_employee=request.vacation_by_employee,
        review_hours=request.review_hours,
        salary_overrides=request.salary_overrides,
    )
    
    # Load line items with employees
    result = await db.execute(
        select(PayrollRun)
        .options(
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.generator),
        )
        .where(PayrollRun.id == payroll_run.id)
    )
    payroll_run = result.scalar_one()
    
    # Convert to response
    line_items = [
        PayrollLineItemResponse(
            id=item.id,
            employee_id=item.employee_id,
            employee_name=item.employee.name,
            regular_minutes=item.regular_minutes,
            overtime_minutes=item.overtime_minutes,
            total_minutes=item.total_minutes,
            pay_rate_cents=item.pay_rate_cents,
            overtime_multiplier=item.overtime_multiplier,
            regular_pay_cents=item.regular_pay_cents,
            overtime_pay_cents=item.overtime_pay_cents,
            total_pay_cents=item.total_pay_cents,
            exceptions_count=item.exceptions_count,
            details_json=item.details_json,
        )
        for item in payroll_run.line_items
    ]
    
    return PayrollRunResponse(
        id=payroll_run.id,
        company_id=payroll_run.company_id,
        payroll_type=payroll_run.payroll_type,
        period_start_date=payroll_run.period_start_date,
        period_end_date=payroll_run.period_end_date,
        pay_date=pay_date_for_run(
            payroll_run.period_end_date,
            await _company_settings_for(db, payroll_run.company_id),
        ),
        timezone=payroll_run.timezone,
        status=payroll_run.status,
        generated_by=payroll_run.generated_by,
        generated_by_name=payroll_run.generator.name if payroll_run.generator else None,
        generated_at=payroll_run.generated_at,
        total_regular_hours=payroll_run.total_regular_hours,
        total_overtime_hours=payroll_run.total_overtime_hours,
        total_gross_pay_cents=payroll_run.total_gross_pay_cents,
        total_rooms_cleaned=sum_rooms_cleaned_from_line_items(payroll_run.line_items),
        created_at=payroll_run.created_at,
        updated_at=payroll_run.updated_at,
        line_items=line_items,
    )


@router.get("/admin/payroll/runs", response_model=List[PayrollRunSummaryResponse])
@handle_endpoint_errors(operation_name="list_payroll_runs")
async def list_payroll_runs_endpoint(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    status: Optional[PayrollStatus] = Query(None),
    payroll_type: Optional[PayrollType] = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """List payroll runs (admin only)."""
    runs, total = await list_payroll_runs(
        db,
        current_user.company_id,
        from_date,
        to_date,
        status,
        payroll_type,
        skip,
        limit,
    )
    
    settings = await _company_settings_for(db, current_user.company_id)

    # Use the payment method saved on the run, including draft overrides.
    summaries = []
    for run in runs:
        payment_totals = {}
        for item in run.line_items:
            method = (item.details_json or {}).get("payment_method") or "Not set"
            payment_totals[method] = payment_totals.get(method, 0) + item.total_pay_cents
        
        summaries.append(
            PayrollRunSummaryResponse(
                id=run.id,
                payroll_type=run.payroll_type,
                period_start_date=run.period_start_date,
                period_end_date=run.period_end_date,
                pay_date=pay_date_for_run(run.period_end_date, settings),
                status=run.status,
                generated_at=run.generated_at,
                total_regular_hours=run.total_regular_hours,
                total_overtime_hours=run.total_overtime_hours,
                total_gross_pay_cents=run.total_gross_pay_cents,
                employee_count=len({item.employee_id for item in run.line_items}),
                total_rooms_cleaned=sum_rooms_cleaned_from_line_items(run.line_items),
                payment_totals_cents=payment_totals,
            )
        )
    
    return summaries


@router.get("/admin/payroll/runs/{payroll_run_id}", response_model=PayrollRunResponse)
@handle_endpoint_errors(operation_name="get_payroll_run")
async def get_payroll_run_endpoint(
    payroll_run_id: str,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Get a payroll run with line items (admin only)."""
    run_id = parse_uuid(payroll_run_id, "Payroll run ID")
    
    payroll_run = await get_payroll_run(db, run_id, current_user.company_id)
    if not payroll_run:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Payroll run not found",
        )
    
    # Load relationships
    result = await db.execute(
        select(PayrollRun)
        .options(
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.generator),
        )
        .where(PayrollRun.id == run_id)
    )
    payroll_run = result.scalar_one()
    
    line_items = [
        PayrollLineItemResponse(
            id=item.id,
            employee_id=item.employee_id,
            employee_name=item.employee.name,
            regular_minutes=item.regular_minutes,
            overtime_minutes=item.overtime_minutes,
            total_minutes=item.total_minutes,
            pay_rate_cents=item.pay_rate_cents,
            overtime_multiplier=item.overtime_multiplier,
            regular_pay_cents=item.regular_pay_cents,
            overtime_pay_cents=item.overtime_pay_cents,
            total_pay_cents=item.total_pay_cents,
            exceptions_count=item.exceptions_count,
            details_json=item.details_json,
        )
        for item in payroll_run.line_items
    ]
    
    return PayrollRunResponse(
        id=payroll_run.id,
        company_id=payroll_run.company_id,
        payroll_type=payroll_run.payroll_type,
        period_start_date=payroll_run.period_start_date,
        period_end_date=payroll_run.period_end_date,
        pay_date=pay_date_for_run(
            payroll_run.period_end_date,
            await _company_settings_for(db, payroll_run.company_id),
        ),
        timezone=payroll_run.timezone,
        status=payroll_run.status,
        generated_by=payroll_run.generated_by,
        generated_by_name=payroll_run.generator.name if payroll_run.generator else None,
        generated_at=payroll_run.generated_at,
        total_regular_hours=payroll_run.total_regular_hours,
        total_overtime_hours=payroll_run.total_overtime_hours,
        total_gross_pay_cents=payroll_run.total_gross_pay_cents,
        total_rooms_cleaned=sum_rooms_cleaned_from_line_items(payroll_run.line_items),
        created_at=payroll_run.created_at,
        updated_at=payroll_run.updated_at,
        line_items=line_items,
    )


@router.get("/payrolls/{payroll_run_id}/report.pdf")
@handle_endpoint_errors(operation_name="get_payroll_report_pdf")
async def get_payroll_report_pdf_endpoint(
    payroll_run_id: str,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """
    Generate and download payroll report PDF (admin only).
    
    Returns a professional PDF report with header, summary cards, employee table,
    notes, and footer.
    """
    from io import BytesIO
    
    run_id = parse_uuid(payroll_run_id, "Payroll run ID")
    
    # Load payroll run with all relationships
    result = await db.execute(
        select(PayrollRun)
        .options(
            selectinload(PayrollRun.company),
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.generator),
        )
        .where(
            and_(
                PayrollRun.id == run_id,
                PayrollRun.company_id == current_user.company_id
            )
        )
    )
    payroll_run = result.scalar_one_or_none()
    
    if not payroll_run:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Payroll run not found",
        )

    pdf_bytes = render_payroll_report_pdf(payroll_run)
    
    # Create filename
    filename = f"payroll-report-{payroll_run.period_start_date}-{payroll_run.period_end_date}.pdf"
    
    return StreamingResponse(
        BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"'
        }
    )


@router.post("/admin/payroll/runs/{payroll_run_id}/finalize", response_model=PayrollRunResponse)
@handle_endpoint_errors(operation_name="finalize_payroll_run")
async def finalize_payroll_run_endpoint(
    payroll_run_id: str,
    request: PayrollFinalizeRequest,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Finalize a payroll run (admin only)."""
    run_id = parse_uuid(payroll_run_id, "Payroll run ID")
    
    payroll_run = await finalize_payroll_run(
        db,
        run_id,
        current_user.company_id,
        current_user.id,
        request.note,
        reviewed_cash_minutes=request.reviewed_cash_minutes,
    )
    
    # Load relationships for response
    result = await db.execute(
        select(PayrollRun)
        .options(
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.generator),
        )
        .where(PayrollRun.id == run_id)
    )
    payroll_run = result.scalar_one()
    
    line_items = [
        PayrollLineItemResponse(
            id=item.id,
            employee_id=item.employee_id,
            employee_name=item.employee.name,
            regular_minutes=item.regular_minutes,
            overtime_minutes=item.overtime_minutes,
            total_minutes=item.total_minutes,
            pay_rate_cents=item.pay_rate_cents,
            overtime_multiplier=item.overtime_multiplier,
            regular_pay_cents=item.regular_pay_cents,
            overtime_pay_cents=item.overtime_pay_cents,
            total_pay_cents=item.total_pay_cents,
            exceptions_count=item.exceptions_count,
            details_json=item.details_json,
        )
        for item in payroll_run.line_items
    ]
    
    return PayrollRunResponse(
        id=payroll_run.id,
        company_id=payroll_run.company_id,
        payroll_type=payroll_run.payroll_type,
        period_start_date=payroll_run.period_start_date,
        period_end_date=payroll_run.period_end_date,
        pay_date=pay_date_for_run(
            payroll_run.period_end_date,
            await _company_settings_for(db, payroll_run.company_id),
        ),
        timezone=payroll_run.timezone,
        status=payroll_run.status,
        generated_by=payroll_run.generated_by,
        generated_by_name=payroll_run.generator.name if payroll_run.generator else None,
        generated_at=payroll_run.generated_at,
        total_regular_hours=payroll_run.total_regular_hours,
        total_overtime_hours=payroll_run.total_overtime_hours,
        total_gross_pay_cents=payroll_run.total_gross_pay_cents,
        total_rooms_cleaned=sum_rooms_cleaned_from_line_items(payroll_run.line_items),
        created_at=payroll_run.created_at,
        updated_at=payroll_run.updated_at,
        line_items=line_items,
    )


@router.post("/admin/payroll/runs/{payroll_run_id}/void", response_model=PayrollRunResponse)
@handle_endpoint_errors(operation_name="void_payroll_run")
async def void_payroll_run_endpoint(
    payroll_run_id: str,
    request: PayrollVoidRequest,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Void a payroll run (admin only)."""
    run_id = parse_uuid(payroll_run_id, "Payroll run ID")
    
    payroll_run = await void_payroll_run(
        db,
        run_id,
        current_user.company_id,
        current_user.id,
        request.reason,
    )
    
    # Load relationships for response
    result = await db.execute(
        select(PayrollRun)
        .options(
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.generator),
        )
        .where(PayrollRun.id == run_id)
    )
    payroll_run = result.scalar_one()
    
    line_items = [
        PayrollLineItemResponse(
            id=item.id,
            employee_id=item.employee_id,
            employee_name=item.employee.name,
            regular_minutes=item.regular_minutes,
            overtime_minutes=item.overtime_minutes,
            total_minutes=item.total_minutes,
            pay_rate_cents=item.pay_rate_cents,
            overtime_multiplier=item.overtime_multiplier,
            regular_pay_cents=item.regular_pay_cents,
            overtime_pay_cents=item.overtime_pay_cents,
            total_pay_cents=item.total_pay_cents,
            exceptions_count=item.exceptions_count,
            details_json=item.details_json,
        )
        for item in payroll_run.line_items
    ]
    
    return PayrollRunResponse(
        id=payroll_run.id,
        company_id=payroll_run.company_id,
        payroll_type=payroll_run.payroll_type,
        period_start_date=payroll_run.period_start_date,
        period_end_date=payroll_run.period_end_date,
        pay_date=pay_date_for_run(
            payroll_run.period_end_date,
            await _company_settings_for(db, payroll_run.company_id),
        ),
        timezone=payroll_run.timezone,
        status=payroll_run.status,
        generated_by=payroll_run.generated_by,
        generated_by_name=payroll_run.generator.name if payroll_run.generator else None,
        generated_at=payroll_run.generated_at,
        total_regular_hours=payroll_run.total_regular_hours,
        total_overtime_hours=payroll_run.total_overtime_hours,
        total_gross_pay_cents=payroll_run.total_gross_pay_cents,
        total_rooms_cleaned=sum_rooms_cleaned_from_line_items(payroll_run.line_items),
        created_at=payroll_run.created_at,
        updated_at=payroll_run.updated_at,
        line_items=line_items,
    )


@router.delete("/admin/payroll/runs/{payroll_run_id}", status_code=status.HTTP_204_NO_CONTENT)
@handle_endpoint_errors(operation_name="delete_payroll_run")
async def delete_payroll_run_endpoint(
    payroll_run_id: str,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Delete a payroll run (only DRAFT status allowed, admin only)."""
    run_id = parse_uuid(payroll_run_id, "Payroll run ID")
    
    await delete_payroll_run(
        db,
        run_id,
        current_user.company_id,
        current_user.id,
    )


@router.post("/admin/payroll/runs/{payroll_run_id}/export")
@handle_endpoint_errors(operation_name="export_payroll")
async def export_payroll_endpoint(
    payroll_run_id: str,
    format: str = Query(..., regex="^(pdf|xlsx|cpa)$"),
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Export a full report or the check-only CPA workbook."""
    run_id = parse_uuid(payroll_run_id, "Payroll run ID")
    result = await db.execute(
        select(PayrollRun)
        .options(
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.generator),
            selectinload(PayrollRun.company),
        )
        .where(PayrollRun.id == run_id, PayrollRun.company_id == current_user.company_id)
    )
    payroll_run = result.scalar_one_or_none()
    if payroll_run is None:
        raise HTTPException(status_code=404, detail="Payroll run not found")

    period = f"{payroll_run.period_start_date}_{payroll_run.period_end_date}"
    if format == "pdf":
        from io import BytesIO

        buffer = BytesIO(render_payroll_report_pdf(payroll_run))
        media_type = "application/pdf"
        disposition = f'inline; filename="payroll_{period}.pdf"'
    else:
        if format == "cpa":
            from app.excel_templates.cpa_payroll import cpa_filename, generate_cpa_workbook

            buffer = generate_cpa_workbook(payroll_run)
            if buffer is None:
                raise HTTPException(status_code=422, detail="No check payments on this run.")
            filename = cpa_filename(payroll_run)
        else:
            buffer = await generate_payroll_excel(db, payroll_run)
            filename = f"payroll_{period}.xlsx"
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disposition = (f'attachment; filename="{filename}"' if filename.isascii()
                       else f"attachment; filename*=UTF-8''{quote(filename, safe='')}")

    # Create audit log
    from app.models.audit_log import AuditLog
    audit_log = AuditLog(
        id=uuid.uuid4(),
        company_id=current_user.company_id,
        actor_user_id=current_user.id,
        action="PAYROLL_EXPORT",
        entity_type="payroll_run",
        entity_id=run_id,
        metadata_json={"format": format},
    )
    db.add(audit_log)
    await db.commit()
    return StreamingResponse(buffer, media_type=media_type, headers={"Content-Disposition": disposition})


@router.get("/payroll/my", response_model=List[EmployeePayrollResponse])
@handle_endpoint_errors(operation_name="get_my_payroll")
async def get_my_payroll_endpoint(
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Get employee's own payroll (finalized only)."""
    from app.models.payroll import PayrollStatus
    from sqlalchemy import select, and_
    from decimal import Decimal
    
    # Use current_user as employee
    employee = current_user
    
    query = select(PayrollRun).join(PayrollLineItem).where(
        and_(
            PayrollRun.company_id == employee.company_id,
            PayrollLineItem.employee_id == employee.id,
            PayrollRun.status == PayrollStatus.FINALIZED,
        )
    )
    
    if from_date:
        query = query.where(PayrollRun.period_start_date >= from_date)
    if to_date:
        query = query.where(PayrollRun.period_end_date <= to_date)
    
    query = query.order_by(PayrollRun.period_start_date.desc())
    
    result = await db.execute(query)
    runs = result.scalars().unique().all()
    
    # Get line items for each run
    payroll_list = []
    for run in runs:
        result = await db.execute(
            select(PayrollLineItem).where(
                and_(
                    PayrollLineItem.payroll_run_id == run.id,
                    PayrollLineItem.employee_id == employee.id,
                )
            )
        )
        line_item = result.scalar_one_or_none()
        if line_item:
            payroll_list.append(
                EmployeePayrollResponse(
                    payroll_run_id=run.id,
                    period_start_date=run.period_start_date,
                    period_end_date=run.period_end_date,
                    payroll_type=run.payroll_type,
                    regular_hours=Decimal(line_item.regular_minutes) / Decimal(60),
                    overtime_hours=Decimal(line_item.overtime_minutes) / Decimal(60),
                    regular_pay_cents=line_item.regular_pay_cents,
                    overtime_pay_cents=line_item.overtime_pay_cents,
                    total_pay_cents=line_item.total_pay_cents,
                    generated_at=run.generated_at,
                )
            )
    
    return payroll_list



@router.post("/admin/payroll/runs/{run_id}/cash/{item_id}")
async def record_cash_payment(
    run_id: UUID, item_id: UUID,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Acknowledge cash already handed to the employee. No funds are transferred."""
    from datetime import datetime, timezone
    from app.models.audit_log import AuditLog

    company_id = current_user.company_id
    run = await db.scalar(select(PayrollRun).where(
        PayrollRun.id == run_id, PayrollRun.company_id == company_id
    ).with_for_update())
    if not run:
        raise HTTPException(404, "Payroll run not found")
    if run.status != PayrollStatus.FINALIZED:
        raise HTTPException(409, "Only finalized payroll can be marked paid.")
    item = await db.scalar(select(PayrollLineItem).where(
        PayrollLineItem.id == item_id, PayrollLineItem.company_id == company_id,
        PayrollLineItem.payroll_run_id == run_id
    ).with_for_update())
    if not item:
        raise HTTPException(404, "Payroll item not found")
    details = item.details_json or {}
    if details.get("payment_method") != "Cash" or item.total_pay_cents <= 0:
        raise HTTPException(409, "A positive cash payroll amount is required.")
    if details.get("cash_payment"):
        return details["cash_payment"]
    payment = {
        "paid_at": datetime.now(timezone.utc).isoformat(),
        "recorded_by": current_user.name,
        "amount_cents": item.total_pay_cents,
    }
    item.details_json = {**details, "cash_payment": payment}
    db.add(AuditLog(company_id=company_id, actor_user_id=current_user.id,
                    action="CASH_PAYMENT_RECORDED", entity_type="payroll_line_item",
                    entity_id=item.id, metadata_json={**payment, "run_id": str(run_id)}))
    await db.commit()
    return payment


@router.put("/admin/payroll/runs/{run_id}/items/{item_id}/payment-method", response_model=DraftPaymentMethod)
async def update_draft_payment_method(
    run_id: UUID, item_id: UUID, change: DraftPaymentMethod,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Override only this draft line, preserving the employee's default."""
    from app.models.audit_log import AuditLog

    company_id = current_user.company_id
    # Serialize with status changes and cash recording, locking the run first.
    run = await db.scalar(select(PayrollRun).where(
        PayrollRun.id == run_id, PayrollRun.company_id == company_id
    ).with_for_update())
    if not run:
        raise HTTPException(404, "Payroll run not found")
    if run.status != PayrollStatus.DRAFT:
        raise HTTPException(409, "Payment methods can only be changed in a draft.")
    item = await db.scalar(select(PayrollLineItem).where(
        PayrollLineItem.id == item_id, PayrollLineItem.company_id == company_id,
        PayrollLineItem.payroll_run_id == run_id
    ).with_for_update())
    if not item:
        raise HTTPException(404, "Payroll item not found")
    details = item.details_json or {}
    if details.get("cash_payment"):
        raise HTTPException(409, "A payment has already been recorded.")
    previous = details.get("payment_method")
    hourly = details.get("pay_method", "HOURLY") == "HOURLY"
    is_cash = change.payment_method == "Cash"
    if change.cash_overtime_enabled is not None and (not hourly or not is_cash or previous != "Cash"):
        raise HTTPException(409, "Refresh payroll and select a cash hourly employee to change overtime.")
    if details.get("review_hours") and change.cash_overtime_enabled is not None:
        raise HTTPException(409, "Restore daily hours before changing automatic overtime.")
    # Older cash drafts keep their original company OT rules until explicitly changed.
    previous_ot = details.get("cash_overtime_enabled", True)
    apply_ot = change.cash_overtime_enabled
    if apply_ot is None:
        apply_ot = previous_ot if previous == change.payment_method else not is_cash
    if previous != change.payment_method or previous_ot != apply_ot:
        updated = {**details, "payment_method": change.payment_method}
        if hourly and details.get("review_hours"):
            updated["cash_overtime_enabled"] = not is_cash
            updated["cash_straight_minutes"] = manual_cash_review(updated, item.regular_minutes, item.overtime_minutes)
            item.details_json = updated
        elif hourly and (previous == "Cash" or is_cash):
            updated["cash_overtime_enabled"] = apply_ot
            lines = (await db.scalars(select(PayrollLineItem).where(
                PayrollLineItem.payroll_run_id == run.id, PayrollLineItem.company_id == company_id
            ))).all()
            await reprice_draft_hours(db, run, lines, item, updated, details.get("days") or {})
        else:
            item.details_json = updated
        action = "DRAFT_PAYMENT_METHOD_CHANGED" if previous != change.payment_method else "DRAFT_CASH_OVERTIME_CHANGED"
        db.add(AuditLog(company_id=company_id, actor_user_id=current_user.id,
                        action=action, entity_type="payroll_line_item",
                        entity_id=item.id, metadata_json={"run_id": str(run_id), "previous": previous,
                                                         "payment_method": change.payment_method,
                                                         "cash_overtime_enabled": apply_ot if is_cash and hourly else None}))
        await db.commit()
    return change


@router.put("/admin/payroll/runs/{run_id}/items/{item_id}/hours")
async def edit_draft_hours(
    run_id: UUID, item_id: UUID, change: DraftHoursUpdate,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    from app.services.payroll_service import update_draft_hours
    await update_draft_hours(db, current_user.company_id, current_user.id, run_id, item_id,
                             change.changes, change.replace_review_hours)
    return {"saved": True}


@router.get("/admin/payroll/runs/{run_id}/items/{item_id}/vacation")
async def vacation_usage(
    run_id: UUID, item_id: UUID,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    """Count finalized vacation. Voiding a run restores usage automatically."""
    company = current_user.company_id
    row = (await db.execute(select(
        PayrollLineItem.employee_id, PayrollRun.period_start_date, PayrollRun.period_end_date
    ).join(PayrollRun, PayrollRun.id == PayrollLineItem.payroll_run_id).where(
        PayrollRun.id == run_id, PayrollRun.company_id == company,
        PayrollLineItem.id == item_id, PayrollLineItem.company_id == company
    ))).one_or_none()
    if not row:
        raise HTTPException(404, "Payroll item not found.")
    settings = await _company_settings_for(db, company)
    if not settings.get("fixed_vacation_allowance"):
        return {"annual_hours": None, "used_minutes": {}}
    usage = await finalized_vacation_usage(
        db, company, [row.employee_id], row.period_start_date, row.period_end_date
    )
    return {"annual_hours": 40, "used_minutes": usage[row.employee_id]}


async def _lock_draft_item(db: AsyncSession, company: UUID, run_id: UUID, item_id: UUID):
    """Lock the run before the line to serialize edits with finalization."""
    run = await db.scalar(select(PayrollRun).where(
        PayrollRun.id == run_id, PayrollRun.company_id == company
    ).with_for_update())
    if not run:
        raise HTTPException(404, "Payroll run not found.")
    if run.status != PayrollStatus.DRAFT:
        raise HTTPException(409, "Only draft payroll can be edited.")
    item = await db.scalar(select(PayrollLineItem).where(
        PayrollLineItem.id == item_id, PayrollLineItem.company_id == company,
        PayrollLineItem.payroll_run_id == run_id
    ).with_for_update())
    if not item:
        raise HTTPException(404, "Payroll item not found.")
    details = item.details_json or {}
    if details.get("cash_payment"):
        raise HTTPException(409, "Payment already recorded.")
    return run, item, details


@router.put("/admin/payroll/runs/{run_id}/items/{item_id}/salary")
async def edit_draft_salary(
    run_id: UUID, item_id: UUID, change: SalaryOverride,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    from app.models.audit_log import AuditLog

    company = current_user.company_id
    run, item, details = await _lock_draft_item(db, company, run_id, item_id)
    if details.get("pay_method") != "SALARIED":
        raise HTTPException(422, "Gross pay can only be edited for salaried employees.")
    if change.previous_cents != item.total_pay_cents:
        raise HTTPException(409, "Gross pay changed. Refresh payroll before editing.")
    if change.gross_cents != item.total_pay_cents:
        run.total_gross_pay_cents += change.gross_cents - item.total_pay_cents
        # Salary covers vacation. Preserve the original period rate for reset.
        item.regular_pay_cents = item.total_pay_cents = change.gross_cents
        db.add(AuditLog(company_id=company, actor_user_id=current_user.id,
                        action="DRAFT_SALARY_CHANGED", entity_type="payroll_line_item",
                        entity_id=item.id, metadata_json={"run_id": str(run_id), **change.model_dump()}))
        await db.commit()
    return {"saved": True}


@router.put("/admin/payroll/runs/{run_id}/items/{item_id}/vacation")
async def edit_draft_vacation(
    run_id: UUID, item_id: UUID, change: DraftVacation,
    current_user: User = Depends(require_permission("payroll")),
    db: AsyncSession = Depends(get_db),
):
    from app.models.audit_log import AuditLog
    from datetime import datetime, timezone

    company = current_user.company_id
    run, item, details = await _lock_draft_item(db, company, run_id, item_id)
    before = details.get("vacation_days", {})
    before_minutes = details.get("vacation_minutes", sum(before.values()))
    expected_minutes = change.previous_minutes if change.previous_minutes is not None else sum(change.previous_days.values())
    if (before != {d.isoformat(): m for d, m in change.previous_days.items()}
            or before_minutes != expected_minutes
            or details.get("vacation_rate_cents") != change.previous_rate_cents):
        raise HTTPException(409, "Vacation changed. Refresh the draft before editing.")
    leave = vacation_details(change, run.period_start_date, run.period_end_date,
                             details.get("pay_method", "HOURLY"), item.pay_rate_cents)
    if before and change.total_minutes == before_minutes:
        # A rate-only edit must not move legacy leave between calendar years.
        leave["vacation_days"] = before
    days, rate, pay = leave["vacation_days"], leave["vacation_rate_cents"], leave["vacation_pay_cents"]
    delta = pay - details.get("vacation_pay_cents", 0)
    item.details_json = {**details, **leave}
    item.total_pay_cents += delta
    run.total_gross_pay_cents += delta
    run.updated_at = datetime.now(timezone.utc)
    db.add(AuditLog(company_id=company, actor_user_id=current_user.id, action="DRAFT_VACATION_CHANGED",
                    entity_type="payroll_line_item", entity_id=item.id,
                    metadata_json={"run_id": str(run_id), "before": before, "after": days,
                                   "before_minutes": before_minutes, "after_minutes": leave["vacation_minutes"],
                                   "previous_rate": change.previous_rate_cents, "rate": rate, "pay_cents": pay}))
    await db.commit()
    return {"saved": True}
