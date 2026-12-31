type PaymentTotals = Record<string, number>

type PayRun = {
  total_gross_pay_cents: number
  employee_count: number
  payment_totals_cents?: PaymentTotals
  status: string
}

type PayLine = {
  employee_id: string
  total_pay_cents: number
  details_json?: { payment_method?: string | null } | null
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
export const formatCurrency = (cents: number) => usd.format(cents / 100)

export function runPaySummary(gross: number, lines: PayLine[]) {
  const totals: PaymentTotals = {}
  for (const line of lines) {
    const method = line.details_json?.payment_method || 'Not set'
    totals[method] = (totals[method] ?? 0) + line.total_pay_cents
  }
  return {
    gross, employees: new Set(lines.map(line => line.employee_id)).size,
    runs: 1, totals,
    balanced: Object.values(totals).reduce((sum, value) => sum + value, 0) === gross,
  }
}

export function overviewPaySummary(rows: PayRun[]) {
  const totals: PaymentTotals = {}
  let gross = 0, employees = 0, runs = 0, balanced = true
  for (const run of rows) {
    if (run.status === 'VOID') continue
    gross += run.total_gross_pay_cents
    employees += run.employee_count
    runs++
    let allocated = 0
    for (const [method, cents] of Object.entries(run.payment_totals_cents ?? {})) {
      totals[method] = (totals[method] ?? 0) + cents
      allocated += cents
    }
    if (allocated !== run.total_gross_pay_cents) balanced = false
  }
  return { gross, employees, runs, totals, balanced }
}

function average(cents: number, count: number) {
  return count ? formatCurrency(Math.round(cents / count)) : '—'
}

export default function PaySummary({ summary, overview = false }: {
  summary: ReturnType<typeof runPaySummary>
  overview?: boolean
}) {
  const { gross, employees, runs, totals, balanced } = summary
  const metrics = [
    [overview ? 'Avg. gross per run' : 'Gross pay', overview ? average(gross, runs) : formatCurrency(gross)],
    ['Avg. per employee', average(gross, employees)],
    ['Cash pay', balanced ? formatCurrency(totals.Cash ?? 0) : '—'],
    ['Check pay', balanced ? formatCurrency(totals.Check ?? 0) : '—'],
  ]
  const extra = Object.entries(totals).filter(([method, cents]) => cents !== 0 && method !== 'Cash' && method !== 'Check')
  return (
    <section aria-label="Pay summary" className="space-y-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-6 lg:grid-cols-4 lg:gap-x-8">
        {metrics.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-sm text-foreground-muted">{label}</dt>
            <dd className="mt-1 text-lg font-semibold tracking-tight tabular-nums text-foreground [overflow-wrap:anywhere] sm:text-2xl">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {overview && runs > 0 && (
        <p className="text-xs tabular-nums text-foreground-muted">
          {formatCurrency(gross)} total · {runs} {runs === 1 ? 'run' : 'runs'} · Excludes void runs
        </p>
      )}
      {!balanced ? (
        <p role="alert" className="text-sm text-danger">Payment totals don’t match gross pay. Refresh payroll to review.</p>
      ) : extra.length > 0 && (
        <p className="text-sm tabular-nums text-foreground-muted">
          {extra.map(([method, cents]) => `${method === 'Not set' ? 'Unassigned' : method} ${formatCurrency(cents)}`).join(' · ')}
        </p>
      )}
    </section>
  )
}
