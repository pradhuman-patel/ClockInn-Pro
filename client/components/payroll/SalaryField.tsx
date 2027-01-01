import { parseGrossCents } from './reviewTotals'

export default function SalaryField({ name, value, disabled, onEdit, onReset }: {
  name: string
  value: string
  disabled: boolean
  onEdit: (value: string) => void
  onReset?: () => void
}) {
  const cents = parseGrossCents(value)
  return (
    <label className="relative block min-w-0">
      <span aria-hidden className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-foreground-muted">$</span>
      <input type="text" inputMode="decimal" aria-label={`Gross pay for ${name}`}
        aria-invalid={cents === null} value={value} disabled={disabled}
        onFocus={event => event.currentTarget.select()}
        onChange={event => onEdit(event.target.value)}
        onBlur={() => {
          if (cents !== null) onEdit((cents / 100).toFixed(2))
        }}
        onKeyDown={event => {
          if (!onReset) return
          if (event.key === 'Escape') onReset()
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
        className="w-full min-w-0 rounded-md border border-border bg-page py-2 pl-5 pr-2 text-right text-base font-medium tabular-nums text-foreground focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60 aria-invalid:border-danger sm:text-sm" />
    </label>
  )
}
