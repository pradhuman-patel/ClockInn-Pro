from pydantic import BaseModel, Field, computed_field, model_validator
from typing import Optional, List, Dict, Literal, Annotated
from datetime import date, datetime, timedelta
from uuid import UUID
from decimal import Decimal
from app.models.payroll import PayrollType, PayrollStatus, AdjustmentType
from app.services.payroll_report_data import include_in_payroll_export


class VacationInput(BaseModel):
    days: Optional[Dict[date, Annotated[int, Field(strict=True, ge=0, le=1440)]]] = Field(None, max_length=31)
    total_minutes: Optional[int] = Field(None, strict=True, ge=0, le=31 * 1440)
    hourly_rate_cents: Optional[int] = Field(None, strict=True, gt=0, le=1000000)

    @model_validator(mode="after")
    def one_vacation_format(self):
        if (self.days is None) == (self.total_minutes is None):
            raise ValueError("Provide either daily vacation entries or a period total.")
        return self


class ReviewHours(BaseModel):
    """Manual period totals and the calculated hours the reviewer saw."""
    pay_method: Literal["HOURLY", "SALARIED", "PER_ROOM"] = "HOURLY"
    regular_minutes: int = Field(strict=True, ge=0)
    overtime_minutes: int = Field(strict=True, ge=0)
    source_regular_minutes: int = Field(strict=True, ge=0)
    source_overtime_minutes: int = Field(strict=True, ge=0)


class SalaryOverride(BaseModel):
    previous_cents: int = Field(strict=True, ge=0, le=2147483647)
    gross_cents: int = Field(strict=True, ge=0, le=2147483647)


class PayrollGenerateRequest(BaseModel):
    payroll_type: PayrollType
    start_date: date
    include_inactive: bool = False
    employee_ids: Optional[List[UUID]] = None
    vacation_by_employee: Dict[UUID, VacationInput] = Field(default_factory=dict)
    review_hours: Dict[UUID, ReviewHours] = Field(default_factory=dict)
    salary_overrides: Dict[UUID, SalaryOverride] = Field(default_factory=dict)
    # entry_id -> paid hours as reviewed in the generate dialog
    entry_hour_overrides: Optional[Dict[str, float]] = None
    # employee_id -> rooms cleaned as reviewed in the generate dialog
    room_count_overrides: Optional[Dict[str, int]] = None
    # Honored only when ENVIRONMENT is not production (ignored otherwise).
    bypass_schedule: bool = False
    
    @model_validator(mode='after')
    def validate_start_date(self):
        """Validate start_date is not in the future (schedule window enforced in service)."""
        if self.start_date > date.today():
            raise ValueError("start_date cannot be in the future")
        return self


class PayrollLineItemResponse(BaseModel):
    id: UUID
    employee_id: UUID
    employee_name: str
    regular_minutes: int
    overtime_minutes: int
    total_minutes: int
    pay_rate_cents: int
    overtime_multiplier: Decimal
    regular_pay_cents: int
    overtime_pay_cents: int
    total_pay_cents: int
    exceptions_count: int
    details_json: Optional[dict] = None

    @computed_field
    @property
    def included_in_export(self) -> bool:
        return include_in_payroll_export(self)

    class Config:
        from_attributes = True


class PayrollRunResponse(BaseModel):
    id: UUID
    company_id: UUID
    payroll_type: PayrollType
    period_start_date: date
    period_end_date: date
    pay_date: Optional[date] = None
    timezone: str
    status: PayrollStatus
    generated_by: UUID
    generated_by_name: Optional[str] = None
    generated_at: datetime
    total_regular_hours: Decimal
    total_overtime_hours: Decimal
    total_gross_pay_cents: int
    total_rooms_cleaned: int = 0
    created_at: datetime
    updated_at: datetime
    line_items: List[PayrollLineItemResponse] = []

    class Config:
        from_attributes = True


class PayrollRunSummaryResponse(BaseModel):
    id: UUID
    payroll_type: PayrollType
    period_start_date: date
    period_end_date: date
    pay_date: Optional[date] = None
    status: PayrollStatus
    generated_at: datetime
    total_regular_hours: Decimal
    total_overtime_hours: Decimal
    total_gross_pay_cents: int
    employee_count: int
    total_rooms_cleaned: int = 0
    payment_totals_cents: Dict[str, int] = Field(default_factory=dict)

    class Config:
        from_attributes = True


class PayrollFinalizeRequest(BaseModel):
    note: Optional[str] = Field(None, max_length=500)
    reviewed_cash_minutes: Dict[UUID, Annotated[int, Field(strict=True, gt=0)]] = Field(default_factory=dict)


class PayrollVoidRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=500)


class PayrollAdjustmentCreate(BaseModel):
    employee_id: UUID
    type: AdjustmentType
    amount_cents: int  # Positive for bonus/reimbursement, negative for deduction
    note: Optional[str] = Field(None, max_length=500)


class PayrollAdjustmentResponse(BaseModel):
    id: UUID
    employee_id: UUID
    employee_name: Optional[str] = None
    type: AdjustmentType
    amount_cents: int
    note: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class EmployeePayrollResponse(BaseModel):
    """Employee's view of their payroll (finalized only)"""
    payroll_run_id: UUID
    period_start_date: date
    period_end_date: date
    payroll_type: PayrollType
    regular_hours: Decimal
    overtime_hours: Decimal
    regular_pay_cents: int
    overtime_pay_cents: int
    total_pay_cents: int
    generated_at: datetime

    class Config:
        from_attributes = True


class PayrollReviewRequest(BaseModel):
    payroll_type: PayrollType
    start_date: date
    include_inactive: bool = False
    bypass_schedule: bool = False
    entry_hour_overrides: Dict[UUID, Annotated[float, Field(ge=0, le=24)]] = Field(default_factory=dict)


class PayrollReviewEntry(BaseModel):
    id: str
    clock_in_at: Optional[str] = None
    clock_out_at: Optional[str] = None
    clock_in_local: Optional[str] = None
    clock_out_local: Optional[str] = None
    break_minutes: int = 0
    status: Optional[str] = None
    minutes: int = 0
    hours: float = 0
    is_open: bool = False
    note: Optional[str] = None


class PayrollReviewEmployee(BaseModel):
    vacation_usage: Optional[Dict[str, int]] = None
    employee_id: str
    employee_name: str
    payment_method: Optional[str] = None
    pay_method: str = "HOURLY"
    pay_rate_cents: int
    overtime_multiplier: float
    rooms_cleaned: Optional[int] = None
    estimated_pay_cents: Optional[int] = None
    room_numbers: List[str] = []
    regular_minutes: int
    overtime_minutes: int
    total_minutes: int
    total_hours: float
    exceptions_count: int
    entry_count: int
    open_entry_count: int
    entries: List[PayrollReviewEntry] = []


class PayrollReviewPreviewResponse(BaseModel):
    payroll_type: str
    period_start: str
    period_end: str
    timezone: str
    breaks_paid: bool
    employee_count: int
    employees: List[PayrollReviewEmployee] = []


class PayrollReviewHoursUpdate(BaseModel):
    hours: float = Field(..., ge=0, le=24)
    break_minutes: Optional[int] = Field(None, ge=0)
    edit_reason: str = Field(
        "Payroll review hours adjustment",
        min_length=1,
        max_length=500,
    )



class DraftPaymentMethod(BaseModel):
    payment_method: Optional[Literal["Cash", "Check", "Direct Deposit"]] = Field(...)
    cash_overtime_enabled: Optional[bool] = Field(None, strict=True)


class DraftDayEdit(BaseModel):
    day: date
    previous_minutes: int = Field(strict=True, ge=0)
    minutes: int = Field(strict=True, ge=0, le=1440)


class DraftHoursUpdate(BaseModel):
    changes: List[DraftDayEdit] = Field(max_length=31)
    replace_review_hours: bool = False

    @model_validator(mode="after")
    def require_change(self):
        if not self.changes and not self.replace_review_hours:
            raise ValueError("Select at least one day to edit.")
        return self


class DraftVacation(VacationInput):
    previous_days: Dict[date, int] = Field(max_length=31)
    previous_minutes: Optional[int] = Field(None, strict=True, ge=0)
    previous_rate_cents: Optional[int] = None
