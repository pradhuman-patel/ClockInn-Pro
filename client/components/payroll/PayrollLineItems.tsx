import { useMemo } from 'react'
import { formatCurrency } from './PaySummary'
import { groupByPayBasis } from './payGroups'
import { formatHours } from './reviewTotals'

export interface PayrollLineItem {
  id: string
  employee_id: string
  employee_name: string
  included_in_export?: boolean
  regular_minutes: number
  overtime_minutes: number
  total_minutes: number
  pay_rate_cents: number
  overtime_multiplier: number
  regular_pay_cents: number
  overtime_pay_cents: number
  total_pay_cents: number
  exceptions_count: number
  details_json?: {
    review_hours?: { regular_minutes: number; overtime_minutes: number }
    vacation_days?: Record<string, number>
    vacation_minutes?: number
    vacation_pay_cents?: number
    vacation_rate_cents?: number | null
    payment_method?: 'Cash' | 'Check' | 'Direct Deposit' | null
    cash_overtime_enabled?: boolean
    cash_straight_minutes?: number
    cash_payment?: { paid_at: string; recorded_by: string; amount_cents: number }
    pay_method?: string
    rooms_cleaned?: number
    rate_cents_per_room?: number
    exceptions?: PayrollExceptionDetail[]
    week_blocks?: Array<{
      regular_limit?: number | null
      entries?: Array<{
        entry_id?: string
        date?: string
        minutes?: number
        hours_overridden?: boolean
      }>
    }>
    days?: Record<string, number>
    hour_overrides_applied?: Record<string, number>
  } | null
}

export interface PayrollExceptionDetail {
  type: string
  entry_id?: string
  date?: string
  clock_in_local?: string | null
  clock_out_local?: string | null
  hours_overridden?: boolean
  message?: string
}

type Props = {
  items: PayrollLineItem[]
  draft: boolean
  busy: boolean
  filtered: boolean
  grossCents: number
  onMethod: (id: string, method: string, overtime?: boolean) => void
  onHours: (item: PayrollLineItem) => void
  onSalary: (item: PayrollLineItem) => void
  onVacation: (item: PayrollLineItem) => void
  onExceptions: (item: PayrollLineItem) => void
}

type Column = { label: string; value: (line: PayrollLineItem) => string }
const rate = (line: PayrollLineItem) => formatCurrency(line.pay_rate_cents)
const regularPay = (line: PayrollLineItem) => formatCurrency(line.regular_pay_cents)
const layouts = {
  HOURLY: {
    grid: 'lg:grid-cols-[minmax(0,1fr)_repeat(3,8%)_repeat(3,11%)_15%]',
    columns: [
      { label: 'Regular hrs', value: line => formatHours(line.regular_minutes) },
      { label: 'OT hrs', value: line => formatHours(line.overtime_minutes) },
      { label: 'Vacation hrs', value: line => formatHours(line.details_json?.vacation_minutes ?? 0) },
      { label: 'Rate', value: rate },
      { label: 'Regular pay', value: regularPay },
      { label: 'OT pay', value: line => formatCurrency(line.overtime_pay_cents) },
    ],
  },
  SALARIED: {
    grid: 'lg:grid-cols-[minmax(0,1fr)_20%_15%]',
    columns: [{ label: 'Base salary', value: rate }],
  },
  PER_ROOM: {
    grid: 'lg:grid-cols-[minmax(0,1fr)_10%_13%_13%_15%]',
    columns: [
      { label: 'Rooms', value: line => String(line.details_json?.rooms_cleaned ?? 0) },
      { label: 'Rate / room', value: rate },
      { label: 'Room pay', value: regularPay },
    ],
  },
} satisfies Record<string, { grid: string; columns: Column[] }>

const editClass = 'min-h-9 rounded-md text-xs font-medium text-accent hover:underline focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50'

export default function PayrollLineItems({
  items, draft, busy, filtered, grossCents, onMethod, onHours, onSalary, onVacation, onExceptions,
}: Props) {
  const groups = useMemo(
    () => groupByPayBasis(items, item => item.details_json?.pay_method, item => item.employee_name),
    [items],
  )
  const hourly = groups.find(group => group.method === 'HOURLY')?.rows ?? []
  const perRoom = groups.find(group => group.method === 'PER_ROOM')?.rows ?? []
  const exceptions = items.reduce((sum, item) => sum + item.exceptions_count, 0)
  const amount = filtered ? items.reduce((sum, item) => sum + item.total_pay_cents, 0) : grossCents

  return (
    <div className="text-sm tabular-nums text-foreground">
      {groups.map(({ method, label, rows }) => {
        const { grid, columns } = layouts[method]
        const isHourly = method === 'HOURLY'
        return (
          <section key={method} aria-labelledby={`payroll-${method}`}>
            <div className={`grid items-center gap-2 border-y border-border bg-page px-4 py-2 text-right text-xs font-medium text-foreground-muted sm:px-5 ${grid}`}>
              <h3 id={`payroll-${method}`} className="text-left text-sm font-semibold text-foreground">
                {label} <span className="ml-1 text-xs font-normal text-foreground-muted">({rows.length})</span>
              </h3>
              {columns.map(col => <span key={col.label} className="hidden lg:block">{col.label}</span>)}
              <span className="hidden lg:block">Gross pay</span>
            </div>
            <ul className="divide-y divide-border">
              {rows.map(item => {
                const details = item.details_json
                const payment = details?.payment_method
                const name = item.employee_name
                const hasVacation = !!details?.vacation_minutes
                return (
                  <li key={item.id} className="px-4 py-3 transition-colors hover:bg-page/50 sm:px-5">
                    <div className={`grid grid-cols-3 items-baseline gap-x-2 gap-y-3 ${grid}`}>
                      <div className="col-span-2 min-w-0 lg:col-span-1">
                        <p className="break-words font-semibold">{name}</p>
                        {!draft && <p className="text-xs text-foreground-muted">{payment || 'Not set'}</p>}
                      </div>
                      {columns.map(col => (
                        <div key={col.label} className="min-w-0 break-words lg:text-right">
                          <span className="block text-xs text-foreground-muted lg:sr-only">{col.label}</span>
                          {col.value(item)}
                        </div>
                      ))}
                      <div className="col-start-3 row-start-1 break-words text-right font-semibold lg:col-auto lg:row-auto">
                        <span className="sr-only">Gross pay </span>{formatCurrency(item.total_pay_cents)}
                      </div>
                    </div>
                    {draft && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                        <select aria-label={`Payment method for ${name}`}
                          className="rounded-md border border-border bg-surface px-2 py-2 text-sm focus-visible:ring-2 focus-visible:ring-accent"
                          value={payment || ''} disabled={busy}
                          onChange={event => onMethod(item.id, event.target.value)}>
                          <option value="">Not set</option>
                          <option>Cash</option>
                          <option>Check</option>
                          <option>Direct Deposit</option>
                        </select>
                        {isHourly && (
                          <button type="button" disabled={busy} className={editClass} onClick={() => onHours(item)}
                            aria-label={`Edit hours for ${name}`}>Edit hours</button>
                        )}
                        {method === 'SALARIED' && (
                          <button type="button" disabled={busy} className={editClass} onClick={() => onSalary(item)}
                            aria-label={`Edit gross pay for ${name}`}>Edit gross pay</button>
                        )}
                        <button type="button" disabled={busy} className={editClass} onClick={() => onVacation(item)}
                          aria-label={`Vacation for ${name}`}>{isHourly ? 'Vacation hours' : 'Vacation'}</button>
                        {isHourly && payment === 'Cash' && !details?.review_hours &&
                          details?.week_blocks?.some(block => block.regular_limit !== null) && (
                            <label className="flex items-center gap-2 text-sm">
                              <input type="checkbox" disabled={busy} className="accent-accent"
                                aria-label={`Apply overtime for ${name}`}
                                checked={details.cash_overtime_enabled ?? true}
                                onChange={event => onMethod(item.id, 'Cash', event.target.checked)} />
                              Apply overtime
                            </label>
                          )}
                      </div>
                    )}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground-muted empty:hidden">
                      {item.included_in_export === false && <span>Excluded from exports</span>}
                      {!item.pay_rate_cents && <span className="font-semibold text-danger">Pay rate required</span>}
                      {isHourly && details?.review_hours && <span>Manual hours</span>}
                      {isHourly && !!details?.cash_straight_minutes && (
                        <span className="font-medium text-amber-800 dark:text-amber-300">
                          {formatHours(details.cash_straight_minutes)}h over threshold at regular rate
                        </span>
                      )}
                      {hasVacation && (
                        <span>{method === 'SALARIED' ? 'Vacation included in salary'
                          : `Vacation pay · ${formatCurrency(details?.vacation_pay_cents ?? 0)}`}</span>
                      )}
                      {item.exceptions_count > 0 && (
                        <button type="button" onClick={() => onExceptions(item)}
                          className="font-semibold text-danger underline underline-offset-2"
                          aria-label={`View exceptions for ${name}`}>
                          {item.exceptions_count} {item.exceptions_count === 1 ? 'exception' : 'exceptions'}
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-page px-4 py-3 sm:px-5">
        <span className="font-semibold">{filtered ? 'Matching total' : 'Total'}</span>
        <div className="order-last flex w-full flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-muted sm:order-none sm:w-auto">
          {hourly.length > 0 && (
            <>
              <span>Regular hrs · {formatHours(hourly.reduce((sum, line) => sum + line.regular_minutes, 0))}</span>
              <span>OT hrs · {formatHours(hourly.reduce((sum, line) => sum + line.overtime_minutes, 0))}</span>
            </>
          )}
          {perRoom.length > 0 && <span>Rooms · {perRoom.reduce((sum, line) => sum + (line.details_json?.rooms_cleaned ?? 0), 0)}</span>}
          {exceptions > 0 && <span>Exceptions · {exceptions}</span>}
        </div>
        <span className="font-semibold">{formatCurrency(amount)}</span>
      </div>
    </div>
  )
}
