'use client'

import { showSessionRetry } from '@/components/SessionBoundary'
import { useEffect, useMemo, useState } from 'react'
import { useRouter, useParams } from 'next/navigation'
import Link from 'next/link'
import Layout from '@/components/Layout'
import PaySummary, { formatCurrency, runPaySummary } from '@/components/payroll/PaySummary'
import api from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { format, parseISO } from 'date-fns'
import logger from '@/lib/logger'
import { useToast } from '@/components/Toast'
import { ButtonSpinner } from '@/components/LoadingSpinner'
import PayrollLineItems, { type PayrollLineItem, type PayrollExceptionDetail } from '@/components/payroll/PayrollLineItems'
import { SendToCpa, DraftCpa } from '@/components/payroll/CpaEmail'
import DraftHoursDialog from '@/components/payroll/DraftHoursDialog'
import DraftSalaryDialog from '@/components/payroll/DraftSalaryDialog'
import ConfirmationDialog from '@/components/ConfirmationDialog'
import { deliverExportBlob, openPreviewTab } from '@/lib/deliverExportBlob'

const exportLabels = {
  pdf: 'View PDF',
  xlsx: 'Export Excel',
  cpa: 'Download for CPA',
} as const
type ExportFormat = keyof typeof exportLabels

interface PayrollRun {
  id: string
  company_id: string
  payroll_type: 'WEEKLY' | 'BIWEEKLY'
  period_start_date: string
  period_end_date: string
  pay_date?: string | null
  timezone: string
  status: 'DRAFT' | 'FINALIZED' | 'VOID'
  generated_by: string
  generated_by_name?: string
  generated_at: string
  total_regular_hours: number | string
  total_overtime_hours: number | string
  total_gross_pay_cents: number
  total_rooms_cleaned?: number
  created_at: string
  updated_at: string
  line_items: PayrollLineItem[]
}

function formatPayDate(value?: string | null) {
  if (!value) return null
  try {
    return format(parseISO(value), 'MMM d, yyyy')
  } catch {
    return value
  }
}

function minutesToHours(minutes: number) {
  return (minutes / 60).toFixed(2)
}

function getExceptionDetails(item: PayrollLineItem): PayrollExceptionDetail[] {
  const stored = item.details_json?.exceptions
  if (Array.isArray(stored) && stored.length > 0) {
    return stored
  }

  // Fallback for older runs that only stored a count
  const fallback: PayrollExceptionDetail[] = []
  const overrides = item.details_json?.hour_overrides_applied || {}
  const weekBlocks = item.details_json?.week_blocks || []
  for (const block of weekBlocks) {
    for (const entry of block.entries || []) {
      if (entry.hours_overridden || (entry.entry_id && overrides[entry.entry_id] != null)) {
        fallback.push({
          type: 'edited',
          entry_id: entry.entry_id,
          date: entry.date,
          hours_overridden: true,
          message: 'Hours adjusted during payroll review',
        })
      }
    }
  }
  if (fallback.length === 0 && item.exceptions_count > 0) {
    fallback.push({
      type: 'unknown',
      message: `${item.exceptions_count} exception${
        item.exceptions_count === 1 ? '' : 's'
      } recorded (open punch or edited time entry). Regenerate payroll to see full details.`,
    })
  }
  return fallback
}

function exceptionTypeLabel(type: string) {
  switch (type) {
    case 'open_punch':
      return 'Open punch'
    case 'edited':
      return 'Edited entry'
    default:
      return 'Exception'
  }
}

function formatPeriod(start: string, end: string) {
  try {
    const s = parseISO(start)
    const e = parseISO(end)
    const sameYear = s.getFullYear() === e.getFullYear()
    const sameMonth = sameYear && s.getMonth() === e.getMonth()

    if (sameMonth) {
      return `${format(s, 'MMM d')} – ${format(e, 'd, yyyy')}`
    }
    if (sameYear) {
      return `${format(s, 'MMM d')} – ${format(e, 'MMM d, yyyy')}`
    }
    return `${format(s, 'MMM d, yyyy')} – ${format(e, 'MMM d, yyyy')}`
  } catch {
    return `${start} – ${end}`
  }
}

function formatPeriodMonthYear(start: string) {
  try {
    return format(parseISO(start), 'MMMM yyyy')
  } catch {
    return ''
  }
}

export default function PayrollDetailsPage() {
  const router = useRouter()
  const params = useParams()
  const payrollRunId = params.id as string
  const toast = useToast()

  const [loading, setLoading] = useState(true)
  const [payrollRun, setPayrollRun] = useState<PayrollRun | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [showVoidModal, setShowVoidModal] = useState(false)
  const [vacationItem, setVacationItem] = useState<PayrollLineItem | null>(null)
  const [editingHours, setEditingHours] = useState<PayrollLineItem | null>(null)
  const [editingSalary, setEditingSalary] = useState<PayrollLineItem | null>(null)
  const [savingMethod, setSavingMethod] = useState<string | null>(null)
  async function saveMethod(itemId: string, value: string, applyOvertime?: boolean) {
    setSavingMethod(itemId)
    try {
      await api.put(`/admin/payroll/runs/${payrollRunId}/items/${itemId}/payment-method`, {
        payment_method: value || null,
        cash_overtime_enabled: applyOvertime,
      })
      await fetchPayrollRun(false)
      toast.success(applyOvertime === undefined ? 'Draft payment method saved' : 'Draft overtime updated')
    } catch (error: any) {
      toast.error(error.response?.data?.detail || 'Could not confirm the change. Reloading payroll.')
      await fetchPayrollRun()
    } finally {
      setSavingMethod(null)
    }
  }
  const [recording, setRecording] = useState(false)
  async function markPaid(item: PayrollLineItem) {
    if (!window.confirm(`Confirm that ${item.employee_name} received ${formatCurrency(item.total_pay_cents)} in cash. This records a payment and does not transfer funds.`)) return
    setRecording(true)
    try {
      await api.post(`/admin/payroll/runs/${payrollRunId}/cash/${item.id}`)
      toast.success('Cash payment recorded')
      await fetchPayrollRun()
    } catch (error: any) {
      toast.error(error.response?.data?.detail || 'Unable to confirm payment. Refresh before trying again.')
    } finally {
      setRecording(false)
    }
  }
  const [finalizing, setFinalizing] = useState(false)
  const [exporting, setExporting] = useState<ExportFormat | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [voiding, setVoiding] = useState(false)
  const [showFinalizeConfirm, setShowFinalizeConfirm] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [search, setSearch] = useState('')
  const [exceptionItem, setExceptionItem] = useState<PayrollLineItem | null>(null)

  useEffect(() => {
    const checkAdminAndFetch = async () => {
      try {
        const user = await getCurrentUser()
        if (user.role !== 'ADMIN') {
          router.push('/dashboard')
          return
        }
        fetchPayrollRun()
      } catch (err: any) {
        logger.error('Authentication error', err as Error, {
          action: 'fetchPayrollRun',
          payrollId: params.id,
        })
        showSessionRetry()
      }
    }
    checkAdminAndFetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, payrollRunId])

  const fetchPayrollRun = async (showLoader = true) => {
    if (showLoader) setLoading(true)
    try {
      const response = await api.get(`/admin/payroll/runs/${payrollRunId}`)
      setPayrollRun(response.data)
    } catch (error: any) {
      if (!showLoader) throw error
      logger.error('Failed to fetch payroll run', error as Error, {
        endpoint: `/admin/payroll/runs/${params.id}`,
      })
      if (error.response?.status === 404) {
        toast.error('Payroll run not found')
        router.push('/payroll')
      } else if (error.response?.status === 403) {
        router.push('/dashboard')
      } else {
        toast.error(error.response?.data?.detail || 'Failed to fetch payroll run')
      }
    } finally {
      setLoading(false)
    }
  }

  const confirmFinalize = async () => {
    setShowFinalizeConfirm(false)
    setFinalizing(true)
    try {
      await api.post(`/admin/payroll/runs/${payrollRunId}/finalize`, {
        reviewed_cash_minutes: Object.fromEntries(cashReview.map(item => [item.id, item.details_json?.cash_straight_minutes])),
      })
      toast.success('Payroll run finalized successfully!')
      fetchPayrollRun()
    } catch (error: any) {
      logger.error('Failed to finalize payroll', error as Error, {
        endpoint: `/admin/payroll/runs/${params.id}/finalize`,
      })
      toast.error(error.response?.data?.detail || 'Failed to finalize payroll')
      if (error.response?.status === 409) await fetchPayrollRun()
    } finally {
      setFinalizing(false)
    }
  }

  const handleVoid = async () => {
    if (!voidReason.trim()) {
      toast.warning('Please provide a reason for voiding')
      return
    }
    setVoiding(true)
    try {
      await api.post(`/admin/payroll/runs/${payrollRunId}/void`, {
        reason: voidReason,
      })
      toast.success('Payroll run voided successfully!')
      setShowVoidModal(false)
      setVoidReason('')
      fetchPayrollRun()
    } catch (error: any) {
      logger.error('Failed to void payroll', error as Error, {
        endpoint: `/admin/payroll/runs/${params.id}/void`,
      })
      toast.error(error.response?.data?.detail || 'Failed to void payroll')
    } finally {
      setVoiding(false)
    }
  }

  const handleExport = async (fileFormat: ExportFormat) => {
    if (!payrollRun) return
    // Open tab during the click gesture so the browser allows PDF preview
    const payrollTabTitle = `Payroll · ${formatPeriod(payrollRun.period_start_date, payrollRun.period_end_date)}`
    const previewWindow = fileFormat === 'pdf' ? openPreviewTab(payrollTabTitle) : null
    setExporting(fileFormat)
    try {
      const response = await api.post(
        `/admin/payroll/runs/${payrollRunId}/export?format=${fileFormat}`,
        {},
        { responseType: 'blob' }
      )
      const filename = fileFormat === 'cpa'
        ? `payroll_cpa_${payrollRun.period_start_date}_${payrollRun.period_end_date}.xlsx`
        : `payroll_${payrollRunId}.${fileFormat}`
      const result = deliverExportBlob(response.data, filename, {
        previewInBrowser: fileFormat === 'pdf',
        previewWindow,
        title: payrollTabTitle,
        mimeType:
          fileFormat === 'pdf'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      if (fileFormat === 'cpa') {
        toast.success('CPA workbook downloaded · Check payments only')
      } else if (result.mode === 'preview') {
        toast.success('PDF opened in a new tab — use the browser to save or print')
      } else {
        toast.success(`Payroll exported as ${fileFormat.toUpperCase()} successfully!`)
      }
    } catch (error: any) {
      if (previewWindow && !previewWindow.closed) {
        previewWindow.close()
      }
      logger.error('Failed to export payroll', error as Error, {
        endpoint: `/admin/payroll/runs/${params.id}/export`,
      })
      if (fileFormat === 'cpa' && error.response?.status === 422) {
        toast.error('No check payments on this run. Refresh payroll to review.')
      } else {
        toast.error(error.response?.data?.detail || 'Failed to export payroll')
      }
    } finally {
      setExporting(null)
    }
  }

  const confirmDelete = async () => {
    setShowDeleteConfirm(false)
    setDeleting(true)
    try {
      await api.delete(`/admin/payroll/runs/${payrollRunId}`)
      toast.success('Payroll run deleted successfully!')
      router.push('/payroll')
    } catch (error: any) {
      logger.error('Failed to delete payroll', error as Error, {
        endpoint: `/admin/payroll/runs/${payrollRunId}`,
      })
      toast.error(error.response?.data?.detail || error.message || 'Failed to delete payroll')
    } finally {
      setDeleting(false)
    }
  }

  const lineItems = useMemo(() => payrollRun?.line_items || [], [payrollRun?.line_items])
  const cashReview = lineItems.filter(item => item.details_json?.cash_straight_minutes)
  const aboveThreshold = cashReview.reduce((sum, item) => sum + (item.details_json?.cash_straight_minutes ?? 0), 0)

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return lineItems
    return lineItems.filter((item) => item.employee_name.toLowerCase().includes(q))
  }, [lineItems, search])

  const summary = useMemo(
    () => runPaySummary(payrollRun?.total_gross_pay_cents ?? 0, lineItems),
    [payrollRun, lineItems]
  )
  const cashItems = lineItems.filter(item => item.details_json?.payment_method === 'Cash')
  const paidCash = cashItems.filter(item => item.details_json?.cash_payment)
    .sort((a, b) => b.details_json!.cash_payment!.paid_at.localeCompare(a.details_json!.cash_payment!.paid_at))

  if (loading) {
    return (
      <Layout>
        <div className="relative mx-auto max-w-6xl py-16">
          <div className="space-y-3">
            <div className="h-40 animate-pulse rounded-lg bg-slate-200/80" />
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-lg bg-slate-100" />
              ))}
            </div>
            <div className="h-72 animate-pulse rounded-lg bg-slate-100" />
          </div>
        </div>
      </Layout>
    )
  }

  if (!payrollRun) {
    return (
      <Layout>
        <div className="relative mx-auto max-w-6xl py-24 text-center">
          <p className="text-sm font-semibold text-slate-800">Payroll run not found</p>
          <Link
            href="/payroll"
            className="mt-4 inline-block text-sm font-semibold text-slate-700 hover:text-slate-900"
          >
            ← Back to Payroll
          </Link>
        </div>
      </Layout>
    )
  }

  const busy = savingMethod !== null || finalizing || voiding || deleting || exporting !== null
  const hasChecks = lineItems.some(item =>
    item.included_in_export !== false && item.details_json?.payment_method === 'Check'
  )

  return (
    <Layout>
      <div className="relative mx-auto max-w-6xl">

        <div className="relative space-y-8 pb-8">
          <div>
            <Link
              href="/payroll"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800"
            >
              ← Back to Payroll
            </Link>
          </div>

          <header className="workspace-title">
            <div>
              <div className="relative flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <p className="text-xs font-medium text-foreground-muted">
                    Payroll run · {payrollRun.payroll_type.toLowerCase()}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight">
                      {formatPeriodMonthYear(payrollRun.period_start_date)}
                    </h1>
                    <span
                      className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset capitalize ${
                        payrollRun.status === 'FINALIZED'
                          ? 'bg-emerald-400/15 text-emerald-800 dark:text-emerald-300 ring-emerald-400/30'
                          : payrollRun.status === 'VOID'
                            ? 'bg-red-400/15 text-red-800 dark:text-red-300 ring-red-400/30'
                            : 'bg-amber-400/15 text-amber-800 dark:text-amber-300 ring-amber-400/30'
                      }`}
                    >
                      {payrollRun.status.toLowerCase()}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-foreground-muted tabular-nums">
                    {formatPeriod(payrollRun.period_start_date, payrollRun.period_end_date)}
                    {formatPayDate(payrollRun.pay_date) ? (
                      <>
                        {' · '}Pay date {formatPayDate(payrollRun.pay_date)}
                      </>
                    ) : null}
                  </p>
                  <p className="mt-1.5 max-w-xl text-sm text-foreground-muted leading-relaxed">
                    {payrollRun.generated_by_name
                      ? `Generated by ${payrollRun.generated_by_name}`
                      : 'Generated'}
                    {' · '}
                    {(() => {
                      try {
                        return format(parseISO(payrollRun.generated_at), 'MMM d, yyyy · h:mm a')
                      } catch {
                        return payrollRun.generated_at
                      }
                    })()}
                    {' · '}
                    {payrollRun.timezone}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2 lg:max-w-[60%] lg:justify-end">
                  {(Object.keys(exportLabels) as ExportFormat[]).map(kind => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => handleExport(kind)}
                      disabled={busy || (kind === 'cpa' && !hasChecks)}
                      title={kind === 'cpa' ? (hasChecks ? 'Check payments only' : 'No check payments on this run') : undefined}
                      className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-3.5 py-2.5 text-sm font-medium text-foreground-muted hover:bg-border-subtle disabled:opacity-50"
                    >
                      {exporting === kind && <ButtonSpinner />}
                      {exportLabels[kind]}
                    </button>
                  ))}
                  {payrollRun.status === 'DRAFT' && <DraftCpa key={payrollRun.id} disabled={busy} />}
                  {payrollRun.status === 'FINALIZED' && hasChecks && (
                    <SendToCpa key={payrollRun.id} runId={payrollRun.id} disabled={busy} />
                  )}
                  {payrollRun.status === 'DRAFT' && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowFinalizeConfirm(true)}
                        disabled={busy}
                        className="inline-flex items-center gap-2 rounded-lg bg-accent px-3.5 py-2.5 text-sm font-semibold text-white shadow-none hover:bg-accent-hover disabled:opacity-50"
                      >
                        {finalizing && <ButtonSpinner />}
                        Finalize
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowVoidModal(true)}
                        disabled={busy}
                        className="rounded-lg border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-sm font-semibold text-red-800 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                      >
                        Void
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowDeleteConfirm(true)}
                        disabled={busy}
                        className="rounded-lg border border-border bg-surface px-3.5 py-2.5 text-sm font-medium text-foreground-muted hover:bg-border-subtle disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </header>

          <PaySummary summary={summary} />

          {cashItems.length > 0 && (
            <details className="rounded-lg border border-border bg-surface" open={payrollRun.status === 'FINALIZED'}>
              <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-accent">
                Cash payments
                <span className="ml-2 font-normal text-foreground-muted">{paidCash.length} of {cashItems.length} paid</span>
              </summary>
              <div className="border-t border-border px-4 py-3">
                {payrollRun.status === 'DRAFT' && <p className="text-sm text-foreground-muted">Finalize payroll before marking cash as paid.</p>}
                {cashItems.filter(item => !item.details_json?.cash_payment).map(item => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span>{item.employee_name} · {formatCurrency(item.total_pay_cents)}</span>
                    {payrollRun.status === 'FINALIZED' && item.total_pay_cents > 0 && (
                      <button type="button" disabled={recording} onClick={() => markPaid(item)}
                        className="rounded-md bg-accent px-3 py-2 font-medium text-white hover:bg-accent-hover disabled:opacity-50">Mark as paid</button>
                    )}
                  </div>
                ))}
                {paidCash.length > 0 && <h3 className="mt-3 text-sm font-semibold">Payment history</h3>}
                {paidCash.map(item => {
                  const payment = item.details_json!.cash_payment!
                  return <div key={item.id} className="py-2 text-sm">
                    <p>{item.employee_name} · Paid {formatCurrency(payment.amount_cents)}</p>
                    <p className="text-foreground-muted">Recorded by {payment.recorded_by} · {new Date(payment.paid_at).toLocaleString()}</p>
                  </div>
                })}
              </div>
            </details>
          )}

          <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-none">
            <div className="px-5 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">Employee line items</p>
                {payrollRun.status === 'DRAFT' && (
                  <p role="status" className="text-sm text-foreground-muted">
                    {savingMethod ? 'Saving payment method…' : 'Payment changes save to this draft only.'}
                  </p>
                )}
                <p className="text-xs text-slate-500 mt-0.5">
                  {filteredItems.length === lineItems.length
                    ? `${lineItems.length} employee${lineItems.length === 1 ? '' : 's'}`
                    : `${filteredItems.length} of ${lineItems.length} employees`}
                </p>
              </div>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search employees"
                placeholder="Search employee…"
                className="w-full sm:w-56 rounded-lg border border-border bg-surface px-3.5 py-2 text-sm text-slate-900 shadow-none focus:outline-none focus:ring-2 focus:ring-accent focus:border-slate-300"
              />
            </div>

            {filteredItems.length === 0 ? (
              <div className="px-6 py-16 text-center">
                <p className="text-sm font-semibold text-slate-800">No employees found</p>
                <p className="mt-1 text-sm text-slate-500">
                  {search ? 'Try a different search' : 'This payroll run has no line items'}
                </p>
              </div>
            ) : (
              <PayrollLineItems
                items={filteredItems}
                draft={payrollRun.status === 'DRAFT'}
                busy={busy}
                filtered={filteredItems.length !== lineItems.length}
                grossCents={payrollRun.total_gross_pay_cents}
                onMethod={saveMethod}
                onHours={setEditingHours}
                onSalary={setEditingSalary}
                onVacation={setVacationItem}
                onExceptions={setExceptionItem}
              />
            )}
          </div>
        </div>

        {editingSalary && payrollRun.status === 'DRAFT' && (
          <DraftSalaryDialog runId={payrollRunId} item={editingSalary}
            onClose={() => setEditingSalary(null)}
            onSaved={() => {
              setEditingSalary(null)
              toast.success('Gross pay saved')
              void fetchPayrollRun()
            }} />
        )}
        {vacationItem && payrollRun.status === 'DRAFT' && (
          <DraftHoursDialog runId={payrollRunId} itemId={vacationItem.id} name={vacationItem.employee_name}
            start={payrollRun.period_start_date} end={payrollRun.period_end_date}
            days={vacationItem.details_json?.vacation_days ?? {}}
            vacation={{
              minutes: vacationItem.details_json?.vacation_minutes,
              salaried: vacationItem.details_json?.pay_method === 'SALARIED',
              perRoom: vacationItem.details_json?.pay_method === 'PER_ROOM',
              rate: vacationItem.details_json?.pay_method === 'PER_ROOM' ? vacationItem.details_json.vacation_rate_cents ?? null : vacationItem.pay_rate_cents,
              previousRate: vacationItem.details_json?.vacation_rate_cents ?? null,
            }}
            onClose={() => setVacationItem(null)}
            onSaved={() => {
              setVacationItem(null)
              toast.success('Vacation saved')
              void fetchPayrollRun()
            }}
          />
        )}
        {editingHours && payrollRun.status === 'DRAFT' && (
          <DraftHoursDialog runId={payrollRunId} itemId={editingHours.id} name={editingHours.employee_name}
            start={payrollRun.period_start_date} end={payrollRun.period_end_date}
            days={editingHours.details_json?.days ?? {}}
            manualHours={!!editingHours.details_json?.review_hours}
            onClose={() => setEditingHours(null)}
            onSaved={() => {
              setEditingHours(null)
              toast.success('Draft hours saved')
              void fetchPayrollRun()
            }}
          />
        )}
        {exceptionItem && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
            <div className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-none">
              <div className="border-b border-slate-800/10 bg-slate-900 px-5 py-4 text-white">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-foreground-muted">
                      Exceptions
                    </p>
                    <h3 className="mt-1 text-xl font-semibold tracking-tight">
                      {exceptionItem.employee_name}
                    </h3>
                    <p className="mt-1 text-sm text-slate-300">
                      {exceptionItem.exceptions_count} exception
                      {exceptionItem.exceptions_count === 1 ? '' : 's'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExceptionItem(null)}
                    className="rounded-lg p-1.5 text-foreground-muted hover:bg-white/10 hover:text-white"
                    aria-label="Close"
                  >
                    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                <ul className="space-y-2">
                  {getExceptionDetails(exceptionItem).map((exc, idx) => (
                    <li
                      key={`${exc.entry_id || 'exc'}-${idx}`}
                      className="rounded-lg border border-border bg-slate-50 px-4 py-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-sm font-semibold text-slate-900">
                          {exceptionTypeLabel(exc.type)}
                        </p>
                        {exc.date && (
                          <p className="shrink-0 text-xs tabular-nums text-slate-500">
                            {(() => {
                              try {
                                return format(parseISO(exc.date), 'MMM d, yyyy')
                              } catch {
                                return exc.date
                              }
                            })()}
                          </p>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-slate-600">
                        {exc.message || 'Flagged during payroll calculation'}
                      </p>
                      {(exc.clock_in_local || exc.clock_out_local) && (
                        <p className="mt-2 text-xs tabular-nums text-slate-500">
                          {exc.clock_in_local || '—'} → {exc.clock_out_local || 'Open'}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="border-t border-slate-100 px-5 py-4">
                <button
                  type="button"
                  onClick={() => setExceptionItem(null)}
                  className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {showVoidModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
            <div className="w-full max-w-md overflow-hidden rounded-lg border border-border bg-surface shadow-none">
              <div className="border-b border-slate-800/10 bg-slate-900 px-5 py-4 text-white">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-foreground-muted">
                      Void run
                    </p>
                    <h3 className="mt-1 text-xl font-semibold tracking-tight">Void payroll</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowVoidModal(false)
                      setVoidReason('')
                    }}
                    className="rounded-lg p-1.5 text-foreground-muted hover:bg-white/10 hover:text-white"
                    aria-label="Close"
                  >
                    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
              <div className="p-5 space-y-4">
                <p className="text-sm text-slate-600">
                  Provide a reason for voiding this payroll run. This cannot be undone.
                </p>
                <textarea
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  rows={4}
                  placeholder="Reason for voiding…"
                  className="block w-full rounded-lg border border-border px-3.5 py-2.5 text-sm shadow-none focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-accent"
                />
                <div className="flex gap-3 border-t border-slate-100 pt-5">
                  <button
                    type="button"
                    onClick={handleVoid}
                    disabled={voiding}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {voiding && <ButtonSpinner />}
                    Void run
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowVoidModal(false)
                      setVoidReason('')
                    }}
                    className="rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <ConfirmationDialog
          isOpen={showFinalizeConfirm}
          title="Finalize Payroll Run"
          message={[
            aboveThreshold > 0 && `${minutesToHours(aboveThreshold)} cash hours above the weekly threshold will be paid at the regular rate. Confirm that no overtime premium is owed.`,
            lineItems.some(item => !item.pay_rate_cents) && 'Pay rate required. Cancel and update missing rates before regenerating payroll.',
            'Finalize this payroll run? This cannot be undone.',
          ].filter(Boolean).join(' ')}
          confirmText={aboveThreshold > 0 ? 'Confirm and finalize' : 'Finalize'}
          cancelText="Cancel"
          type="warning"
          onConfirm={confirmFinalize}
          onCancel={() => setShowFinalizeConfirm(false)}
        />

        <ConfirmationDialog
          isOpen={showDeleteConfirm}
          title="Delete Payroll Run"
          message="Are you sure you want to delete this payroll run? This action cannot be undone."
          confirmText="Delete"
          cancelText="Cancel"
          type="warning"
          onConfirm={confirmDelete}
          onCancel={() => setShowDeleteConfirm(false)}
        />
      </div>
    </Layout>
  )
}
