'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { format, parseISO } from 'date-fns'
import api from '@/lib/api'
import DraftHoursDialog, { type ReviewVacation } from './DraftHoursDialog'
import { formatCurrency } from './PaySummary'
import SalaryField from './SalaryField'
import { formatHours, groupReviewRows, parseHours, reviewTotals, type ReviewEmployee, type ReviewHours, type ReviewInputs, type SalaryOverride } from './reviewTotals'
import logger from '@/lib/logger'
import { ButtonSpinner } from '@/components/LoadingSpinner'

export type PayrollGenerateFormValues = {
  payroll_type: 'WEEKLY' | 'BIWEEKLY'
  start_date: string
  include_inactive: boolean
  entry_hour_overrides?: Record<string, number>
  review_hours?: Record<string, ReviewHours>
  salary_overrides?: Record<string, SalaryOverride>
  vacation_by_employee?: Record<string, ReviewVacation>
  room_count_overrides?: Record<string, number>
  reviewed_room_rates?: Record<string, number>
  bypass_schedule?: boolean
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
}

// Align gross pay and actions while showing only the inputs for each pay basis.
const reviewGrid = {
  HOURLY: 'md:grid-cols-[minmax(0,1fr)_repeat(3,9%)_10%_16%_6.5rem]',
  SALARIED: 'md:grid-cols-[minmax(0,1fr)_16%_6.5rem]',
  PER_ROOM: 'md:grid-cols-[minmax(0,1fr)_10%_16%_6.5rem]',
}
const mobileLabel = 'block text-xs text-foreground-muted md:sr-only'
const secondary = 'rounded-md border border-border bg-surface px-3 py-2 text-xs font-medium text-foreground hover:bg-page focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'
const primary = 'inline-flex items-center justify-center gap-2 rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'
const inputClass = 'w-20 rounded-md border border-border bg-surface px-2 py-2 text-right text-sm focus-visible:ring-2 focus-visible:ring-accent'
type HourKey = 'regular' | 'overtime' | 'vacation'

function HourField({ label, name, value, minutes, maxHours, disabled, onEdit }: {
  label: string
  name: string
  value?: string
  minutes: number
  maxHours: number
  disabled: boolean
  onEdit: (value: string | undefined) => void
}) {
  const parsed = parseHours(value, minutes, maxHours)
  return (
    <label className="block min-w-0">
      <span className={mobileLabel + ' mb-1'}>{label}</span>
      <input
        type="text" inputMode="decimal" aria-label={`${label} hours for ${name}`}
        aria-invalid={parsed === null} disabled={disabled}
        value={value ?? formatHours(minutes)} onFocus={e => e.currentTarget.select()}
        onChange={e => onEdit(e.target.value)}
        onBlur={() => {
          if (value === undefined) return
          if (value === '' || parsed === minutes) onEdit(undefined)
          else if (parsed !== null) onEdit(formatHours(parsed))
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') onEdit(undefined)
        }}
        className="w-full min-w-0 rounded-md border border-border bg-page px-1.5 py-2 text-right text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60 aria-invalid:border-danger sm:text-sm"
      />
    </label>
  )
}

function formatPeriodLabel(start: string, end: string) {
  try {
    return `${format(parseISO(start), 'MMM d')} – ${format(parseISO(end), 'MMM d, yyyy')}`
  } catch {
    return `${start} – ${end}`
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
}: Props) {
  const [step, setStep] = useState<'setup' | 'review'>('setup')
  const [payrollType, setPayrollType] = useState<PayrollGenerateFormValues['payroll_type']>(
    initialValues.payroll_type
  )
  const [startDate, setStartDate] = useState(initialValues.start_date)
  const [includeInactive, setIncludeInactive] = useState(initialValues.include_inactive)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [preview, setPreview] = useState<ReviewPreview | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [hours, setHours] = useState<Record<string, number>>({})
  const [inputs, setInputs] = useState<Record<string, ReviewInputs>>({})
  const [vacationEmployee, setVacationEmployee] = useState<ReviewEmployee | null>(null)
  // Closing an open punch is a separate write. Never repeat it if repricing fails.
  const closedPunches = useRef(new Set<string>())

  useEffect(() => {
    if (!open) return
    setStep('setup')
    setPayrollType(initialValues.payroll_type)
    setStartDate(initialValues.start_date)
    setIncludeInactive(initialValues.include_inactive)
    setPreview(null)
    setSelectedId(null)
    setEdits({})
    setHours({})
    setInputs({})
    setVacationEmployee(null)
    closedPunches.current.clear()
  }, [open, initialValues])

  const maxHours = payrollType === 'BIWEEKLY' ? 336 : 168
  const { rows, totalMinutes, totalCents, openPunches, reviewHours, salaries, vacations, roomCounts, roomRates } = useMemo(
    () => reviewTotals(preview?.employees ?? [], inputs, maxHours),
    [preview, inputs, maxHours]
  )
  const groups = useMemo(() => groupReviewRows(rows), [rows])
  const invalid = rows.some(row => row.error)
  const busy = generating || loadingPreview
  const dirty = Object.keys(edits).length > 0
  const ready = rows.length > 0 && !openPunches && !dirty && !busy && !invalid
  const request = {
    payroll_type: payrollType,
    start_date: startDate,
    include_inactive: includeInactive,
    bypass_schedule: Boolean(testMode || initialValues.bypass_schedule),
  }

  const computedEnd = useMemo(() => {
    if (!startDate) return ''
    try {
      const end = parseISO(startDate)
      end.setDate(end.getDate() + (payrollType === 'BIWEEKLY' ? 13 : 6))
      return format(end, 'yyyy-MM-dd')
    } catch {
      return ''
    }
  }, [startDate, payrollType])

  function closeDetails() {
    setSelectedId(null)
    setEdits({})
  }

  function updateInputs(id: string, changes: ReviewInputs) {
    setInputs(current => ({ ...current, [id]: { ...current[id], ...changes } }))
  }

  async function loadPreview(employee?: ReviewEmployee) {
    if (busy) return
    setLoadingPreview(true)
    try {
      const overrides = employee ? { ...hours } : {}
      if (employee) {
        for (const entry of employee.entries) {
          const value = edits[entry.id]
          if (value === undefined && !entry.is_open) continue
          if (!value?.trim() || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 24) {
            onError('Enter hours between 0 and 24 for each edited or open punch.')
            return
          }
          overrides[entry.id] = Number(value)
        }
        for (const entry of employee.entries) {
          if (!entry.is_open || closedPunches.current.has(entry.id)) continue
          await api.put(`/admin/payroll/review-entries/${entry.id}/hours`, {
            hours: overrides[entry.id],
            break_minutes: entry.break_minutes,
            edit_reason: 'Payroll review hours adjustment',
          })
          closedPunches.current.add(entry.id)
        }
      }
      const { data } = await api.post<ReviewPreview>('/admin/payroll/review-preview', {
        ...request, entry_hour_overrides: overrides,
      })
      setPreview(data)
      setHours(overrides)
      if (!employee) {
        setInputs({})
        closedPunches.current.clear()
      }
      closeDetails()
      setStep('review')
    } catch (error: any) {
      logger.error('Failed to calculate payroll preview', error as Error)
      const detail = error.response?.data?.detail
      onError(typeof detail === 'string' ? detail : 'Could not calculate payroll. Please try again.')
    } finally {
      setLoadingPreview(false)
    }
  }

  function handleGenerate() {
    if (!ready) return
    return onGenerate({
      ...request,
      entry_hour_overrides: hours,
      review_hours: reviewHours,
      salary_overrides: salaries,
      vacation_by_employee: vacations,
      room_count_overrides: roomCounts,
      reviewed_room_rates: roomRates,
    })
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-2 backdrop-blur-sm sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="review-title"
        className={`flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-lg border border-border bg-surface text-foreground ${step === 'review' ? 'max-w-5xl' : 'max-w-2xl'}`}>
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-4 sm:px-6">
          <div>
            <h2 id="review-title" className="text-xl font-semibold tracking-tight">
              {testMode ? 'Test payroll' : step === 'setup' ? 'Generate payroll' : 'Review hours'}
            </h2>
            {step === 'review' && preview && (
              <p className="mt-1 text-sm text-foreground-muted">
                {formatPeriodLabel(preview.period_start, preview.period_end)} · {rows.length} {rows.length === 1 ? 'employee' : 'employees'}
              </p>
            )}
          </div>
          {step === 'review' && (
            <dl aria-live="polite" className="order-last grid w-full grid-cols-2 gap-4 tabular-nums sm:order-none sm:ml-auto sm:w-auto sm:gap-8 sm:text-right">
              <div>
                <dt className="text-xs text-foreground-muted">Total hours <span className="sr-only">including vacation</span></dt>
                <dd className="text-lg font-semibold">{invalid ? '—' : formatHours(totalMinutes)}</dd>
              </div>
              <div>
                <dt className="text-xs text-foreground-muted">Total amount</dt>
                <dd className="text-lg font-semibold">{invalid ? '—' : formatCurrency(totalCents)}</dd>
              </div>
            </dl>
          )}
          <button type="button" disabled={busy} onClick={onClose} className="rounded-md p-1.5 text-foreground-muted hover:bg-page hover:text-foreground" aria-label="Close">
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
          </button>
        </header>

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
                onClick={() => loadPreview()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {loadingPreview ? (
                  <>
                    <ButtonSpinner />
                    Loading…
                  </>
                ) : (
                  'Review hours'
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
            <div className="min-h-0 flex-1 overflow-y-auto scroll-pt-12 px-4 sm:px-6">
              {openPunches > 0 && (
                <p role="alert" className="border-b border-border py-3 text-sm text-foreground">
                  {openPunches} open {openPunches === 1 ? 'punch' : 'punches'}. Check hours to close before generating.
                </p>
              )}
              {!rows.length && <p className="py-8 text-center text-sm text-foreground-muted">No eligible employees for this period.</p>}
              {groups.map(group => {
                const hourly = group.method === 'HOURLY'
                const perRoom = group.method === 'PER_ROOM'
                const salary = group.method === 'SALARIED'
                const columns = reviewGrid[group.method]
                return (
                  <section key={group.method} aria-labelledby={`group-${group.method}`}>
                    <div className={columns + ' sticky top-0 z-10 -mx-4 grid items-center gap-x-2 border-y border-border bg-page px-4 py-2 text-right text-xs font-medium text-foreground-muted sm:-mx-6 sm:px-6'}>
                      <h3 id={`group-${group.method}`} className="flex items-baseline gap-2 text-left text-sm font-semibold text-foreground">
                        {group.label}
                        <span className="text-xs font-normal tabular-nums text-foreground-muted">
                          ({group.rows.length})
                        </span>
                      </h3>
                      {perRoom && <span className="hidden pr-2 md:block">Rooms</span>}
                      {hourly && (
                        <>
                          <span className="hidden pr-2 md:block">Regular</span>
                          <span className="hidden pr-2 md:block">OT</span>
                          <span className="hidden pr-2 md:block">Vacation</span>
                          <span className="hidden md:block">Total hrs</span>
                        </>
                      )}
                      <span className="hidden md:block">Gross pay</span>
                    </div>
                    <ul className="divide-y divide-border tabular-nums">
                      {group.rows.map(({ emp, minutes, cents, leaveMinutes, roomCount, invalidRooms, manual, error, needsRate }) => {
                        const id = emp.employee_id
                        const expanded = selectedId === id
                        const locked = busy || (dirty && !expanded)
                        const open = emp.open_entry_count > 0
                        const toggle = hourly ? 'Check hours' : 'Details'
                        const action = expanded ? (dirty ? 'Discard edits' : 'Hide details') : toggle
                        const hourField = (field: HourKey, label: string, source: number) => (
                          <HourField label={label} name={emp.employee_name} minutes={source}
                            value={inputs[id]?.[field]} maxHours={maxHours}
                            disabled={locked || (field !== 'vacation' && (dirty || open))}
                            onEdit={value => updateInputs(id, { [field]: value })} />
                        )
                        return (
                          <li key={id}>
                            <div className={columns + ' grid grid-cols-4 items-center gap-x-2 gap-y-2 py-3 text-sm md:py-2.5 md:text-right'}>
                              <div className="col-span-2 min-w-0 self-start text-left md:col-span-1 md:self-center">
                                <p className="break-words font-semibold">{emp.employee_name}</p>
                                <div className="flex flex-wrap items-center gap-x-2 text-xs text-foreground-muted">
                                  <span>{emp.payment_method || 'Not set'}</span>
                                  {perRoom && <span>{formatCurrency(emp.pay_rate_cents)}/room</span>}
                                  {salary && (salaries[id] || (inputs[id]?.salary !== undefined && error)) && (
                                    <button type="button" disabled={locked} onClick={() => updateInputs(id, { salary: undefined })}
                                      aria-label={`Reset gross pay for ${emp.employee_name}`}
                                      className="font-medium text-accent hover:underline">
                                      Reset to {formatCurrency(emp.estimated_pay_cents)}
                                    </button>
                                  )}
                                  {perRoom && inputs[id]?.rooms !== undefined && (
                                    <button type="button" disabled={locked} onClick={() => updateInputs(id, { rooms: undefined })}
                                      aria-label={`Reset rooms for ${emp.employee_name}`} className="text-accent hover:underline">Reset rooms</button>
                                  )}
                                </div>
                                {!emp.pay_rate_cents && <p className="text-xs font-medium text-danger">Pay rate required</p>}
                                {open && <p className="text-xs font-medium text-danger">Open punch</p>}
                                {hourly && manual && (
                                  <button type="button" disabled={locked} aria-label={`Reset worked hours for ${emp.employee_name}`}
                                    onClick={() => updateInputs(id, { regular: undefined, overtime: undefined })}
                                    className="text-xs font-medium text-accent hover:underline">Reset hours</button>
                                )}
                              </div>
                              {perRoom && (
                                <label className="col-span-2 col-start-1 row-start-2 flex min-w-0 items-center gap-2 md:col-auto md:row-auto md:block">
                                  <span className={mobileLabel}>Rooms</span>
                                  <input type="text" inputMode="numeric" disabled={locked}
                                    aria-label={`Rooms cleaned by ${emp.employee_name}`} aria-invalid={invalidRooms}
                                    value={inputs[id]?.rooms ?? String(roomCount)}
                                    onFocus={e => e.currentTarget.select()}
                                    onChange={e => updateInputs(id, { rooms: e.target.value })}
                                    onBlur={() => {
                                      if (!inputs[id]?.rooms || (!invalidRooms && roomCount === (emp.rooms_cleaned ?? 0))) {
                                        updateInputs(id, { rooms: undefined })
                                      }
                                    }}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') e.currentTarget.blur()
                                      if (e.key === 'Escape') updateInputs(id, { rooms: undefined })
                                    }}
                                    className="w-16 min-w-0 rounded-md border border-border bg-page px-1.5 py-2 text-right text-base focus-visible:ring-2 focus-visible:ring-accent aria-invalid:border-danger sm:text-sm md:w-full" />
                                </label>
                              )}
                              {hourly && (
                                <>
                                  {hourField('regular', 'Regular', emp.regular_minutes)}
                                  {hourField('overtime', 'OT', emp.overtime_minutes)}
                                  {hourField('vacation', 'Vacation', 0)}
                                  <div className="text-right">
                                    <span className={mobileLabel + ' mb-1'}>Total hrs</span>
                                    <span className="block py-2">{error ? '—' : formatHours(minutes)}</span>
                                  </div>
                                </>
                              )}
                              <div className={`col-span-2 col-start-3 row-start-1 flex flex-col items-end justify-between text-right md:contents ${perRoom ? 'row-span-2 self-stretch' : ''}`}>
                                {salary ? (
                                  <div className="ml-auto w-full max-w-36">
                                    <span className={mobileLabel + ' mb-1 text-right'}>Gross pay</span>
                                    <SalaryField name={emp.employee_name} disabled={locked}
                                      value={inputs[id]?.salary ?? (emp.estimated_pay_cents / 100).toFixed(2)}
                                      onEdit={salary => updateInputs(id, { salary })}
                                      onReset={() => updateInputs(id, { salary: undefined })} />
                                  </div>
                                ) : (
                                  <div className="justify-self-end whitespace-nowrap text-base font-semibold md:text-sm">
                                    <span className="sr-only">Gross pay </span>{error ? '—' : formatCurrency(cents)}
                                  </div>
                                )}
                                <button type="button" disabled={locked} aria-expanded={expanded}
                                  aria-label={`${action} for ${emp.employee_name}`}
                                  onClick={() => expanded ? closeDetails() : setSelectedId(id)}
                                  className="inline-flex min-h-10 items-center justify-end gap-1 justify-self-end rounded-md px-1 text-xs font-medium text-foreground-muted transition-colors hover:bg-page hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 md:min-h-9">
                                  {action}
                                  <ChevronDown aria-hidden className={`size-4 shrink-0 transition-transform duration-150 ease-out ${expanded ? 'rotate-180' : ''}`} />
                                </button>
                              </div>
                            </div>
                            {error && (
                              <p role="alert" className="mb-3 text-sm text-danger">
                                {error}
                                {perRoom && needsRate && (
                                  <button type="button" disabled={locked} onClick={() => setVacationEmployee(emp)}
                                    className="ml-2 font-medium text-accent underline">Set vacation rate</button>
                                )}
                              </p>
                            )}
                            {expanded && (
                              <div className="mb-4 space-y-3 rounded-lg border border-border bg-surface-elevated p-3 sm:p-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                  <span className="text-foreground-muted">
                                    {salary ? 'Fixed salary per period' : perRoom
                                      ? formatCurrency(emp.pay_rate_cents) + ' per room'
                                      : formatCurrency(emp.pay_rate_cents) + ' per hour'}
                                    {' · '}{emp.payment_method || 'Payment method not set'}
                                    {manual ? ' · Manual hours' : emp.pay_method === 'HOURLY' && emp.payment_method === 'Cash' && ' · OT off'}
                                  </span>
                                  <button type="button" disabled={busy} onClick={() => setVacationEmployee(emp)} className={secondary}>
                                    {leaveMinutes ? 'Edit vacation hours' : 'Add vacation hours'}
                                  </button>
                                </div>
                                {!hourly ? (
                                  <p className="text-xs text-foreground-muted">
                                    {perRoom
                                      ? `Pay is based on ${roomCount} rooms × ${formatCurrency(emp.pay_rate_cents)}.`
                                      : 'Edit gross pay for this period only.'}
                                  </p>
                                ) : !emp.entries.length ? (
                                  <p className="text-sm text-foreground-muted">No time entries in this period.</p>
                                ) : (
                                  <>
                                    <p className="text-xs text-foreground-muted">
                                      {manual ? 'Reset hours to edit individual shifts.' : open ? 'Applying hours closes open punches. Closed shift edits affect only this payroll.'
                                        : 'Edits apply only to this payroll.'}
                                    </p>
                                    <div className="grid grid-cols-[1fr_1fr_4rem_5rem] gap-2 text-xs font-medium text-foreground-muted max-sm:hidden">
                                      <span>Clock in</span><span>Clock out</span><span>Break</span><span className="text-right">Hours</span>
                                    </div>
                                    <div className="divide-y divide-border">
                                      {emp.entries.map(entry => (
                                        <div key={entry.id} className="grid grid-cols-[1fr_5rem] items-center gap-x-2 py-2 text-sm sm:grid-cols-[1fr_1fr_4rem_5rem]">
                                          <span><span className="sm:sr-only">In </span>{entry.clock_in_local || '—'}</span>
                                          <span><span className="sm:sr-only">Out </span>{entry.is_open
                                            ? <strong className="text-danger">Open</strong> : entry.clock_out_local || '—'}</span>
                                          <span className="text-foreground-muted"><span className="sm:sr-only">Break </span>{entry.break_minutes}m</span>
                                          <input type="number" min={0} max={24} step={0.01} inputMode="decimal"
                                            aria-label={`Hours for ${emp.employee_name}, ${entry.clock_in_local}`}
                                            disabled={busy || manual} placeholder="Hours"
                                            value={edits[entry.id] ?? (entry.is_open ? '' : entry.hours)}
                                            onChange={e => setEdits({ ...edits, [entry.id]: e.target.value })}
                                            className={inputClass + ' max-sm:col-start-2 max-sm:row-start-1 max-sm:row-span-3'} />
                                        </div>
                                      ))}
                                    </div>
                                  </>
                                )}
                                {(dirty || open) && (
                                  <div className="flex justify-end gap-2">
                                    <button type="button" className={secondary} disabled={busy} onClick={closeDetails}>Cancel</button>
                                    <button type="button" className={primary} disabled={busy || !dirty} onClick={() => loadPreview(emp)}>
                                      {loadingPreview ? 'Updating…' : open ? 'Close punches and apply' : 'Apply hours'}
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-4 sm:px-6">
              <button type="button" disabled={busy} className={secondary} onClick={() => {
                const changed = dirty || invalid || Object.keys(salaries).length || Object.keys(reviewHours).length || Object.keys(vacations).length || Object.values(inputs).some(input => input.rooms !== undefined) || Object.keys(hours).length
                if (!changed || window.confirm('Going back clears edits for this payroll. Continue?')) setStep('setup')
              }}>Back</button>
              <div className="flex items-center gap-2">
                <button type="button" disabled={busy} className={secondary + ' hidden sm:block'} onClick={onClose}>Cancel</button>
                <button type="button" disabled={!ready} onClick={handleGenerate} className={primary}>
                  {generating && <ButtonSpinner />}
                  {generating ? 'Generating…' : 'Generate payroll'}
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
            perRoom: vacationEmployee.pay_method === 'PER_ROOM',
            rate: vacationEmployee.pay_method === 'PER_ROOM'
              ? vacations[vacationEmployee.employee_id]?.hourly_rate_cents ?? null
              : vacationEmployee.pay_rate_cents,
            previousRate: vacations[vacationEmployee.employee_id]?.hourly_rate_cents ?? null,
          }}
          onClose={() => setVacationEmployee(null)}
          onApply={leave => {
            const id = vacationEmployee.employee_id
            updateInputs(id, { vacation: formatHours(leave.total_minutes), vacationRate: leave.hourly_rate_cents })
            setVacationEmployee(null)
          }}
        />
      )}
    </div>
  )
}
