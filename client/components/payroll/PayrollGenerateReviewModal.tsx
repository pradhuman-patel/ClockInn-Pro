'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { format, parseISO } from 'date-fns'
import api from '@/lib/api'
import DraftHoursDialog, { type ReviewVacation } from './DraftHoursDialog'
import logger from '@/lib/logger'
import { ButtonSpinner } from '@/components/LoadingSpinner'

export type PayrollGenerateFormValues = {
  payroll_type: 'WEEKLY' | 'BIWEEKLY'
  start_date: string
  include_inactive: boolean
  entry_hour_overrides?: Record<string, number>
  vacation_by_employee?: Record<string, ReviewVacation>
  room_count_overrides?: Record<string, number>
  bypass_schedule?: boolean
}

type ReviewEntry = {
  id: string
  clock_in_at: string | null
  clock_out_at: string | null
  clock_in_local: string | null
  clock_out_local: string | null
  break_minutes: number
  status: string | null
  minutes: number
  hours: number
  is_open: boolean
  note: string | null
}

type ReviewEmployee = {
  employee_id: string
  employee_name: string
  vacation_usage?: Record<string, number> | null
  payment_method?: string | null
  pay_method?: 'HOURLY' | 'PER_ROOM' | 'SALARIED'
  pay_rate_cents: number
  overtime_multiplier: number
  rooms_cleaned?: number | null
  estimated_pay_cents?: number | null
  room_numbers?: string[]
  regular_minutes: number
  overtime_minutes: number
  total_minutes: number
  total_hours: number
  exceptions_count: number
  entry_count: number
  open_entry_count: number
  entries: ReviewEntry[]
}

type ReviewPreview = {
  payroll_type: string
  period_start: string
  period_end: string
  timezone: string
  breaks_paid: boolean
  employee_count: number
  employees: ReviewEmployee[]
}

type Props = {
  open: boolean
  scheduleLocked: boolean
  testMode?: boolean
  nextPayDate?: string | null
  initialValues: PayrollGenerateFormValues
  generating: boolean
  onClose: () => void
  onGenerate: (values: PayrollGenerateFormValues) => Promise<void>
  onError: (message: string) => void
  onInfo: (message: string) => void
}

function formatHours(hours: number) {
  return `${Number(hours || 0).toFixed(2)}h`
}

function formatCurrencyFromCents(cents: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format((cents || 0) / 100)
}

function isPerRoomEmployee(emp: ReviewEmployee) {
  return String(emp.pay_method || '').toUpperCase() === 'PER_ROOM'
}

function parseDraftRooms(raw: string | undefined, fallback: number) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.round(n)
}

function employeeDisplayRooms(emp: ReviewEmployee, roomsDraft: Record<string, string>) {
  return parseDraftRooms(roomsDraft[emp.employee_id], emp.rooms_cleaned ?? 0)
}

function employeeSummaryLabel(
  emp: ReviewEmployee,
  drafts: Record<string, string>,
  roomsDraft: Record<string, string> = {}
) {
  if (emp.pay_method === 'SALARIED') return `Salary · ${formatCurrencyFromCents(emp.pay_rate_cents)}`
  if (isPerRoomEmployee(emp)) {
    const rooms = employeeDisplayRooms(emp, roomsDraft)
    const pay = rooms * (emp.pay_rate_cents || 0)
    return `${rooms} room${rooms === 1 ? '' : 's'} · ${formatCurrencyFromCents(pay)}`
  }
  return formatHours(employeeDisplayHours(emp, drafts))
}

function formatPeriodLabel(start: string, end: string) {
  try {
    return `${format(parseISO(start), 'MMM d')} – ${format(parseISO(end), 'MMM d, yyyy')}`
  } catch {
    return `${start} – ${end}`
  }
}

function parseDraftHours(raw: string | undefined, fallback: number) {
  if (raw === undefined || raw === '') return fallback
  const hours = parseFloat(raw)
  return Number.isFinite(hours) ? hours : fallback
}

function entryDisplayHours(entry: ReviewEntry, drafts: Record<string, string>) {
  return parseDraftHours(drafts[entry.id], entry.hours || 0)
}

function employeeDisplayHours(emp: ReviewEmployee, drafts: Record<string, string>) {
  return emp.entries.reduce((sum, entry) => sum + entryDisplayHours(entry, drafts), 0)
}

function applyDraftHoursToEmployee(
  emp: ReviewEmployee,
  drafts: Record<string, string>
): ReviewEmployee {
  const entries = emp.entries.map((entry) => {
    const hours = entryDisplayHours(entry, drafts)
    const minutes = Math.max(0, Math.round(hours * 60))
    return {
      ...entry,
      hours,
      minutes,
      is_open: false,
    }
  })
  const total_minutes = entries.reduce((sum, entry) => sum + entry.minutes, 0)
  return {
    ...emp,
    entries,
    total_minutes,
    total_hours: Math.round((total_minutes / 60) * 100) / 100,
    open_entry_count: 0,
  }
}

export default function PayrollGenerateReviewModal({
  open,
  scheduleLocked,
  testMode = false,
  nextPayDate,
  initialValues,
  generating,
  onClose,
  onGenerate,
  onError,
  onInfo,
}: Props) {
  const [step, setStep] = useState<'setup' | 'review'>('setup')
  const [payrollType, setPayrollType] = useState<PayrollGenerateFormValues['payroll_type']>(
    initialValues.payroll_type
  )
  const [startDate, setStartDate] = useState(initialValues.start_date)
  const [includeInactive, setIncludeInactive] = useState(initialValues.include_inactive)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [preview, setPreview] = useState<ReviewPreview | null>(null)
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null)
  const [verifiedIds, setVerifiedIds] = useState<Set<string>>(new Set())
  const [hoursDraft, setHoursDraft] = useState<Record<string, string>>({})
  const [vacations, setVacations] = useState<Record<string, ReviewVacation>>({})
  const [vacationEmployee, setVacationEmployee] = useState<ReviewEmployee | null>(null)
  const [roomsDraft, setRoomsDraft] = useState<Record<string, string>>({})
  const [savingEntryId, setSavingEntryId] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const originalHours = useRef<Record<string, number>>({})

  useEffect(() => {
    if (!open) return
    setStep('setup')
    setPayrollType(initialValues.payroll_type)
    setStartDate(initialValues.start_date)
    setIncludeInactive(initialValues.include_inactive)
    setPreview(null)
    setSelectedEmployeeId(null)
    setVerifiedIds(new Set())
    setHoursDraft({})
    setRoomsDraft({})
    setVacations({})
    setVacationEmployee(null)
    originalHours.current = {}
  }, [open, initialValues])

  const selectedEmployee = useMemo(
    () => preview?.employees.find((e) => e.employee_id === selectedEmployeeId) || null,
    [preview, selectedEmployeeId]
  )

  const allVerified =
    !!preview &&
    preview.employees.length > 0 &&
    preview.employees.every((e) => verifiedIds.has(e.employee_id))

  const verifiedCount = preview
    ? preview.employees.filter((e) => verifiedIds.has(e.employee_id)).length
    : 0

  const computedEnd = useMemo(() => {
    if (!startDate) return ''
    try {
      const start = parseISO(startDate)
      const days = payrollType === 'BIWEEKLY' ? 13 : 6
      const end = new Date(start)
      end.setDate(end.getDate() + days)
      return format(end, 'yyyy-MM-dd')
    } catch {
      return ''
    }
  }, [startDate, payrollType])

  const syncOverridesFromDrafts = (drafts: Record<string, string>, employees: ReviewEmployee[]) => {
    const next: Record<string, number> = {}
    employees.forEach((emp) => {
      emp.entries.forEach((entry) => {
        const hours = entryDisplayHours(entry, drafts)
        if (hours !== originalHours.current[entry.id]) next[entry.id] = hours
      })
    })
    return next
  }

  const loadPreview = useCallback(async () => {
    if (!startDate) {
      onError('Period start is required')
      return
    }
    setLoadingPreview(true)
    try {
      const params = new URLSearchParams({
        payroll_type: payrollType,
        start_date: startDate,
        include_inactive: String(includeInactive),
      })
      if (testMode || initialValues.bypass_schedule) {
        params.set('bypass_schedule', 'true')
      }
      const response = await api.get(`/admin/payroll/review-preview?${params}`)
      const data = response.data as ReviewPreview
      setPreview(data)
      setVacations({})
      setVerifiedIds(new Set())
      setSelectedEmployeeId(data.employees[0]?.employee_id || null)
      const drafts: Record<string, string> = {}
      const roomDrafts: Record<string, string> = {}
      data.employees.forEach((emp) => {
        emp.entries.forEach((entry) => {
          if (!entry.is_open) originalHours.current[entry.id] = entry.hours
          drafts[entry.id] = entry.is_open ? '' : String(entry.hours)
        })
        if (isPerRoomEmployee(emp)) {
          roomDrafts[emp.employee_id] = String(emp.rooms_cleaned ?? 0)
        }
      })
      setHoursDraft(drafts)
      setRoomsDraft(roomDrafts)
      setStep('review')
      if (!data.employees.length) {
        onError('No eligible employees found for this period')
      }
    } catch (error: any) {
      logger.error('Failed to load payroll review preview', error as Error, {
        endpoint: '/admin/payroll/review-preview',
      })
      onError(error.response?.data?.detail || 'Failed to load employees for review')
    } finally {
      setLoadingPreview(false)
    }
  }, [payrollType, startDate, includeInactive, onError, testMode, initialValues.bypass_schedule])

  const persistEntryHours = async (entry: ReviewEntry, hours: number) => {
    await api.put(`/admin/payroll/review-entries/${entry.id}/hours`, {
      hours,
      break_minutes: entry.break_minutes,
      edit_reason: 'Payroll review hours adjustment',
    })
  }

  const saveEmployeeHours = async (employee: ReviewEmployee, drafts: Record<string, string>) => {
    if (isPerRoomEmployee(employee) || employee.pay_method === 'SALARIED') return
    for (const entry of employee.entries) {
      const hours = entryDisplayHours(entry, drafts)
      if (hours < 0 || !Number.isFinite(hours)) {
        throw new Error(`Enter valid hours for ${employee.employee_name}`)
      }
      // Open punches must have hours typed
      if (entry.is_open && (drafts[entry.id] === undefined || drafts[entry.id] === '')) {
        throw new Error(`Set hours for open punch for ${employee.employee_name}`)
      }
      // Closed-shift hours may represent only a slice of an overnight shift.
      // Use payroll overrides for those edits, never rewrite the clock-out.
      if (entry.is_open) {
        setSavingEntryId(entry.id)
        await persistEntryHours(entry, hours)
      }
    }
    // Update local preview so totals/hours match what was typed
    setPreview((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        employees: prev.employees.map((emp) =>
          emp.employee_id === employee.employee_id
            ? applyDraftHoursToEmployee(emp, drafts)
            : emp
        ),
      }
    })
    setHoursDraft((prev) => {
      const next = { ...prev }
      employee.entries.forEach((entry) => {
        next[entry.id] = String(entryDisplayHours(entry, drafts))
      })
      return next
    })
  }

  const saveEmployeeRooms = (employee: ReviewEmployee, drafts: Record<string, string>) => {
    const raw = drafts[employee.employee_id]
    if (raw !== undefined && raw !== '') {
      const parsed = Number(raw)
      if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
        throw new Error(`Enter a whole number of rooms for ${employee.employee_name}`)
      }
    }
    const rooms = employeeDisplayRooms(employee, drafts)
    const pay = rooms * (employee.pay_rate_cents || 0)
    setPreview((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        employees: prev.employees.map((emp) =>
          emp.employee_id === employee.employee_id
            ? { ...emp, rooms_cleaned: rooms, estimated_pay_cents: pay }
            : emp
        ),
      }
    })
    setRoomsDraft((prev) => ({ ...prev, [employee.employee_id]: String(rooms) }))
    return rooms
  }

  const verifySelectedEmployee = async () => {
    if (!selectedEmployee || !preview) return
    setVerifying(true)
    try {
      try {
        if (isPerRoomEmployee(selectedEmployee)) {
          saveEmployeeRooms(selectedEmployee, roomsDraft)
        } else {
          await saveEmployeeHours(selectedEmployee, hoursDraft)
        }
      } catch (error: any) {
        onError(
          error?.response?.data?.detail ||
            error?.message ||
            'Failed to save before verify'
        )
        return
      }

      const currentId = selectedEmployee.employee_id
      const employees = preview.employees
      const currentIndex = employees.findIndex((e) => e.employee_id === currentId)

      const nextVerified = new Set(verifiedIds)
      nextVerified.add(currentId)

      let upcomingId: string | null = null
      for (let i = currentIndex + 1; i < employees.length; i++) {
        if (!nextVerified.has(employees[i].employee_id)) {
          upcomingId = employees[i].employee_id
          break
        }
      }

      setVerifiedIds(nextVerified)
      setSelectedEmployeeId(upcomingId)
      onInfo(`${selectedEmployee.employee_name} verified`)
    } finally {
      setSavingEntryId(null)
      setVerifying(false)
    }
  }

  const handleGenerate = async () => {
    if (!allVerified || !preview) {
      onError('Verify every employee before generating')
      return
    }
    // Capture overrides synchronously before any awaits (avoid stale React state)
    const overrides = syncOverridesFromDrafts(hoursDraft, preview.employees)
    const roomOverrides: Record<string, number> = {}
    try {
      for (const emp of preview.employees) {
        if (isPerRoomEmployee(emp)) {
          roomOverrides[emp.employee_id] = saveEmployeeRooms(emp, roomsDraft)
        } else {
          await saveEmployeeHours(emp, hoursDraft)
        }
      }
      await onGenerate({
        payroll_type: payrollType,
        start_date: startDate,
        include_inactive: includeInactive,
        entry_hour_overrides: overrides,
        vacation_by_employee: vacations,
        room_count_overrides: Object.keys(roomOverrides).length ? roomOverrides : undefined,
        bypass_schedule: testMode || initialValues.bypass_schedule,
      })
    } catch (error: any) {
      logger.error('Failed during payroll generate from review', error as Error)
      onError(
        error?.response?.data?.detail ||
          error?.message ||
          'Failed to save hours before generate'
      )
    } finally {
      setSavingEntryId(null)
    }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-none">
        <div className="border-b border-slate-800/10 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-foreground-muted">
                {testMode
                  ? 'Development only'
                  : step === 'setup'
                    ? 'New payroll run'
                    : 'Review hours'}
              </p>
              <h3 className="mt-1 text-xl font-semibold tracking-tight">
                {testMode ? 'Test payroll' : 'Generate payroll'}
              </h3>
              {preview && (
                <p className="mt-1 text-sm text-slate-300">
                  {formatPeriodLabel(preview.period_start, preview.period_end)} · {verifiedCount}/
                  {preview.employee_count} verified
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-foreground-muted hover:bg-white/10 hover:text-white"
              aria-label="Close"
            >
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {step === 'setup' ? (
          <div className="space-y-4 overflow-y-auto p-5">
            {testMode && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                Development mode — pay-schedule window is bypassed so you can test any period.
              </p>
            )}
            {scheduleLocked && !testMode && (
              <p className="rounded-lg border border-border bg-slate-50 px-3 py-2 text-xs text-slate-600">
                Period is locked from your pay schedule
                {nextPayDate ? ` (payday ${nextPayDate})` : ''}.
              </p>
            )}
            <div>
              <label htmlFor="generate-payrollType" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground-muted">
                Payroll type
              </label>
              <select
                id="generate-payrollType"
                value={payrollType}
                disabled={scheduleLocked && !testMode}
                onChange={(e) => setPayrollType(e.target.value as 'WEEKLY' | 'BIWEEKLY')}
                className="block w-full rounded-lg border border-border px-3.5 py-2.5 text-sm shadow-none focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-accent"
              >
                <option value="WEEKLY">Weekly</option>
                <option value="BIWEEKLY">Biweekly</option>
              </select>
            </div>
            <div>
              <label htmlFor="generate-startDate" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground-muted">
                Period start
              </label>
              <input
                type="date"
                id="generate-startDate"
                value={startDate}
                readOnly={scheduleLocked && !testMode}
                onChange={(e) => setStartDate(e.target.value)}
                className="block w-full rounded-lg border border-border px-3.5 py-2.5 text-sm shadow-none focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>
            {computedEnd && (
              <div>
                <label htmlFor="generate-computedEnd" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground-muted">
                  Period end
                </label>
                <input
                  type="date"
                  id="generate-computedEnd"
                  value={computedEnd}
                  disabled
                  className="block w-full rounded-lg border border-border bg-slate-50 px-3.5 py-2.5 text-sm text-slate-500"
                />
              </div>
            )}
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-accent"
              />
              Include inactive employees
            </label>
            <div className="flex gap-3 border-t border-slate-100 pt-5">
              <button
                type="button"
                disabled={loadingPreview || !startDate}
                onClick={loadPreview}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {loadingPreview ? (
                  <>
                    <ButtonSpinner />
                    Loading…
                  </>
                ) : (
                  'Review employees'
                )}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <p className="mb-3 text-xs text-slate-500">
                Closed shift adjustments apply only to this payroll. Entering hours for an open punch closes it when you verify.
                Generate stays locked until everyone is verified.
              </p>
              {preview?.employees.some(emp => !emp.pay_rate_cents) && (
                <p role="alert" className="mb-3 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
                  <strong>Pay rate required.</strong> Flagged employees will have $0 gross pay in this draft.
                  Set their rates in Employees and reopen payroll review to recalculate.
                </p>
              )}
              <div className="overflow-hidden rounded-lg border border-slate-200">
                {preview?.employees.map((emp, index) => {
                  const verified = verifiedIds.has(emp.employee_id)
                  const expanded = emp.employee_id === selectedEmployeeId
                  const leave = vacations[emp.employee_id]
                  const minutes = leave?.total_minutes ?? 0
                  const vacationPay = Math.round(minutes * (leave?.hourly_rate_cents ?? 0) / 60)
                  return (
                    <div
                      key={emp.employee_id}
                      className={index > 0 ? 'border-t border-slate-200' : undefined}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedEmployeeId((current) =>
                            current === emp.employee_id ? null : emp.employee_id
                          )
                        }
                        className={`flex w-full items-center gap-3 px-4 py-3.5 text-left transition ${
                          expanded ? 'bg-slate-50' : 'bg-surface hover:bg-slate-50/80'
                        } ${verified ? 'border-l-4 border-l-emerald-600' : 'border-l-4 border-l-transparent'}`}
                        aria-expanded={expanded}
                      >
                        <svg
                          className={`h-4 w-4 shrink-0 text-foreground-muted transition-transform ${
                            expanded ? 'rotate-90' : ''
                          }`}
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                          aria-hidden
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M9 5l7 7-7 7"
                          />
                        </svg>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold text-slate-900">
                            {emp.employee_name}
                          </span>
                          {!emp.pay_rate_cents && (
                            <span className="block text-xs font-semibold text-danger">Pay rate required</span>
                          )}
                          <span className="mt-0.5 block text-xs text-slate-500">
                            {employeeSummaryLabel(emp, hoursDraft, roomsDraft)} · {emp.payment_method || 'Payment method not set'}
                            {!isPerRoomEmployee(emp) &&
                            emp.entries.some(
                              (e) => e.is_open && !(hoursDraft[e.id] || '').trim()
                            )
                              ? ' · open punch'
                              : ''}
                            {isPerRoomEmployee(emp) ? ' · per room' : ''}
                            {emp.pay_method === 'HOURLY' && emp.payment_method === 'Cash' ? ' · OT off' : ''}
                          </span>
                          {minutes > 0 && (
                            <span className="mt-1 block text-xs font-medium text-foreground">
                              Vacation · {formatHours(minutes / 60)} · {emp.pay_method === 'SALARIED' ? 'Included in salary' : formatCurrencyFromCents(vacationPay)}
                            </span>
                          )}
                        </span>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ${
                            verified
                              ? 'bg-emerald-600 text-white shadow-none'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {verified ? (
                            <>
                              <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                              </svg>
                              Verified
                            </>
                          ) : (
                            'Review'
                          )}
                        </span>
                      </button>

                      {expanded && (
                        <div className="space-y-3 border-t border-slate-100 bg-surface px-4 py-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm text-slate-600">
                              {emp.pay_method === 'SALARIED'
                                ? 'Fixed pay for this period'
                                : isPerRoomEmployee(emp)
                                ? employeeSummaryLabel(emp, hoursDraft, roomsDraft)
                                : `${employeeSummaryLabel(emp, hoursDraft, roomsDraft)} worked`}
                              {minutes > 0 && emp.pay_method === 'HOURLY' &&
                                ` · ${formatHours(employeeDisplayHours(emp, hoursDraft) + minutes / 60)} paid`}
                            </p>
                            <button
                              type="button"
                              disabled={verifying || generating || savingEntryId !== null}
                              onClick={() => setVacationEmployee(emp)}
                              className="rounded-md border border-border bg-surface px-3 py-2 text-sm font-medium text-foreground hover:bg-surface-elevated disabled:opacity-50"
                            >
                              {minutes ? 'Edit vacation hours' : 'Add vacation hours'}
                            </button>
                            <button
                              type="button"
                              disabled={verifying || verified || savingEntryId !== null}
                              onClick={verifySelectedEmployee}
                              className="rounded-lg bg-emerald-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                            >
                              {verified
                                ? 'Verified'
                                : verifying || savingEntryId
                                  ? 'Saving…'
                                  : isPerRoomEmployee(emp)
                                    ? 'Verify rooms'
                                    : emp.pay_method === 'SALARIED' ? 'Verify salary' : 'Verify hours'}
                            </button>
                          </div>

                          {isPerRoomEmployee(emp) ? (
                            <div className="rounded-lg border border-border bg-slate-50 px-4 py-4">
                              <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground-muted">
                                Rooms cleaned
                              </label>
                              <div className="flex flex-wrap items-center gap-3">
                                <input
                                  type="number"
                                  min={0}
                                  max={9999}
                                  step={1}
                                  value={roomsDraft[emp.employee_id] ?? String(emp.rooms_cleaned ?? 0)}
                                  onChange={(e) => {
                                    const value = e.target.value
                                    setRoomsDraft((prev) => ({ ...prev, [emp.employee_id]: value }))
                                    setVerifiedIds((prev) => {
                                      if (!prev.has(emp.employee_id)) return prev
                                      const next = new Set(prev)
                                      next.delete(emp.employee_id)
                                      return next
                                    })
                                  }}
                                  className="w-28 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm tabular-nums focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-accent"
                                />
                                <p className="text-sm text-slate-600">
                                  × {formatCurrencyFromCents(emp.pay_rate_cents)}/room ={' '}
                                  <span className="font-semibold text-slate-900">
                                    {formatCurrencyFromCents(
                                      employeeDisplayRooms(emp, roomsDraft) * (emp.pay_rate_cents || 0)
                                    )}
                                  </span>
                                </p>
                              </div>
                              <p className="mt-2 text-xs text-slate-500">
                                From Cleaning Done sheets in this period. Adjust if needed, then
                                verify.
                              </p>
                            </div>
                          ) : emp.pay_method === 'SALARIED' ? null : emp.entries.length === 0 ? (
                            <p className="rounded-lg border border-dashed border-border bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
                              No time entries in this period. Verify if zero hours is correct.
                            </p>
                          ) : (
                            <div className="overflow-x-auto rounded-lg border border-slate-200">
                              <table className="min-w-full text-sm">
                                <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-foreground-muted">
                                  <tr>
                                    <th className="px-3 py-2.5">Clock in</th>
                                    <th className="px-3 py-2.5">Clock out</th>
                                    <th className="px-3 py-2.5">Break</th>
                                    <th className="px-3 py-2.5">Hours</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {emp.entries.map((entry) => (
                                    <tr key={entry.id} className="bg-surface">
                                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-slate-700">
                                        {entry.clock_in_local || '—'}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-slate-700">
                                        {entry.is_open ? (
                                          <span className="font-medium text-amber-700">Open</span>
                                        ) : (
                                          entry.clock_out_local || '—'
                                        )}
                                      </td>
                                      <td className="px-3 py-2.5 tabular-nums text-slate-600">
                                        {entry.break_minutes}m
                                      </td>
                                      <td className="px-3 py-2.5">
                                        <input
                                          type="number"
                                          min={0}
                                          max={24}
                                          step={0.25}
                                          value={hoursDraft[entry.id] ?? ''}
                                          onChange={(e) => {
                                            const value = e.target.value
                                            setHoursDraft((prev) => ({
                                              ...prev,
                                              [entry.id]: value,
                                            }))
                                            setVerifiedIds((prev) => {
                                              if (!prev.has(emp.employee_id)) return prev
                                              const next = new Set(prev)
                                              next.delete(emp.employee_id)
                                              return next
                                            })
                                          }}
                                          className="w-20 rounded-lg border border-border px-2 py-1.5 text-sm tabular-nums focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-accent"
                                        />
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-surface px-5 py-4">
              <button
                type="button"
                onClick={() => {
                  if (!Object.keys(vacations).length || window.confirm('Going back will clear vacation entries from this review. Continue?')) setStep('setup')
                }}
                className="rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Back
              </button>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-border px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!allVerified || generating}
                  onClick={handleGenerate}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {generating ? (
                    <>
                      <ButtonSpinner />
                      Generating…
                    </>
                  ) : (
                    'Generate payroll'
                  )}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      {vacationEmployee && preview && (
        <DraftHoursDialog
          name={vacationEmployee.employee_name}
          start={preview.period_start}
          end={preview.period_end}
          days={{}}
          reviewUsage={vacationEmployee.vacation_usage}
          vacation={{
            minutes: vacations[vacationEmployee.employee_id]?.total_minutes,
            salaried: vacationEmployee.pay_method === 'SALARIED',
            perRoom: isPerRoomEmployee(vacationEmployee),
            rate: isPerRoomEmployee(vacationEmployee)
              ? vacations[vacationEmployee.employee_id]?.hourly_rate_cents ?? null
              : vacationEmployee.pay_rate_cents,
            previousRate: vacations[vacationEmployee.employee_id]?.hourly_rate_cents ?? null,
          }}
          onClose={() => setVacationEmployee(null)}
          onApply={leave => {
            const id = vacationEmployee.employee_id
            const next = { ...vacations }
            if (leave.total_minutes) next[id] = leave
            else delete next[id]
            setVacations(next)
            setVerifiedIds(previous => {
              const updated = new Set(previous)
              updated.delete(id)
              return updated
            })
            setVacationEmployee(null)
          }}
        />
      )}
    </div>
  )
}
