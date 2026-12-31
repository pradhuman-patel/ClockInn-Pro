'use client'

import { useEffect, useRef, useState } from 'react'
import { eachDayOfInterval, format, parseISO } from 'date-fns'
import api from '@/lib/api'

export type ReviewVacation = {
  total_minutes: number
  hourly_rate_cents: number | null
}

type Props = {
  name: string
  start: string
  end: string
  vacation?: { salaried?: boolean; minutes?: number; rate: number | null; previousRate: number | null; perRoom: boolean }
  days: Record<string, number>
  manualHours?: boolean
  onClose: () => void
} & (
  | { runId: string; itemId: string; onSaved: () => void; onApply?: never; reviewUsage?: never }
  | { runId?: never; itemId?: never; onSaved?: never; onApply: (value: ReviewVacation) => void; reviewUsage?: Record<string, number> | null }
)

export default function DraftHoursDialog({ runId, itemId, name, start, end, days, vacation, manualHours = false, onClose, onSaved, onApply, reviewUsage }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const previousMinutes = vacation?.minutes ?? Object.values(days).reduce((sum, n) => sum + n, 0)
  const [hours, setHours] = useState(() => previousMinutes ? String(Number((previousMinutes / 60).toFixed(2))) : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  const [usage, setUsage] = useState<{ annual_hours: number | null; used_minutes: Record<string, number> }>()
  const [usageError, setUsageError] = useState(false)
  const [rate, setRate] = useState(!vacation?.salaried && vacation?.rate ? (vacation.rate / 100).toFixed(2) : '')
  const vacationPath = `/admin/payroll/runs/${runId}/items/${itemId}/vacation`
  const isVacation = !!vacation && !!runId
  useEffect(() => {
    if (!isVacation) return
    api.get(vacationPath).then(res => setUsage(res.data)).catch(() => setUsageError(true))
  }, [isVacation, vacationPath])

  const visibleUsage = onApply
    ? reviewUsage && { annual_hours: 40, used_minutes: reviewUsage }
    : usage
  const dates = eachDayOfInterval({ start: parseISO(start), end: parseISO(end) })
  const changes = Object.entries(values).map(([day, value]) => ({
    day, previous_minutes: days[day] ?? 0, minutes: Math.round(Number(value) * 60),
  })).filter(row => row.minutes !== row.previous_minutes)
  const total = vacation
    ? Math.round(Number(hours) * 60)
    : previousMinutes + changes.reduce((sum, row) => sum + row.minutes - row.previous_minutes, 0)
  const cents = Math.round(Number(rate) * 100)
  const dirty = vacation
    ? total !== previousMinutes || (vacation.perRoom && total > 0 && cents !== vacation.previousRate)
    : changes.length > 0 || manualHours

  async function save() {
    if (saving || !dirty) return
    if (vacation && !vacation.salaried && total > 0 && !cents) {
      setError('Set an hourly rate before adding vacation.')
      return
    }
    if (onApply) {
      onApply({
        total_minutes: total,
        hourly_rate_cents: total && cents ? cents : null,
      })
      return
    }
    setSaving(true)
    setError('')
    try {
      if (vacation) {
        await api.put(vacationPath, {
          total_minutes: total, previous_minutes: previousMinutes,
          previous_days: days, previous_rate_cents: vacation.previousRate,
          hourly_rate_cents: total && cents ? cents : null,
        })
      } else await api.put(`/admin/payroll/runs/${runId}/items/${itemId}/hours`, {
        changes, replace_review_hours: manualHours,
      })
      onSaved()
    } catch (err: any) {
      const detail = err.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Unable to confirm the hours. Refresh payroll before trying again.')
      setSaving(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="hours-title" onCancel={event => {
      event.preventDefault()
      if (!saving) onClose()
    }} className="m-auto w-[min(30rem,94vw)] rounded-lg border border-border bg-surface p-0 text-foreground backdrop:bg-black/50">
      <form className="flex max-h-[88dvh] flex-col" onSubmit={event => { event.preventDefault(); void save() }}>
        <header className="border-b border-border p-4">
          <h2 id="hours-title" className="font-semibold">{vacation ? 'Vacation hours' : 'Edit hours'} · {name}</h2>
          {!vacation && <p className="mt-1 text-sm text-foreground-muted">
            {manualHours ? 'Using daily hours replaces the manual regular and OT totals and recalculates overtime.'
              : 'Draft only. Original punches stay unchanged.'}
          </p>}
          {vacation && (
            <div className="space-y-1 text-sm empty:hidden">
              {visibleUsage && Object.entries(visibleUsage.used_minutes).map(([year, minutes]) => (
                <p className="mt-1 text-foreground-muted" key={year}>
                  {year} · {Number((minutes / 60).toFixed(2))} of {visibleUsage.annual_hours} hours used
                </p>
              ))}
              {usageError && <p>Annual usage unavailable.</p>}
              {vacation.perRoom ? (
                <label className="mt-2 flex items-center justify-between">Vacation rate ($/hour)
                  <input type="number" min="0.01" max="10000" step="0.01" required={total > 0} disabled={saving || !total}
                    value={rate} onChange={e => setRate(e.target.value)} className="w-24 rounded-md border border-border bg-page p-2" />
                </label>
              ) : !vacation.salaried && !rate && <p className="mt-1 text-danger">Hourly pay rate required</p>}
            </div>
          )}
        </header>
        <div className="min-h-0 overflow-y-auto px-4">
          {vacation ? (
            <label className="flex items-center justify-between gap-3 py-4 text-sm">
              <span>Total vacation hours
                <span className="block text-foreground-muted">
                  {format(dates[0], 'MMM d')} – {format(dates[dates.length - 1], 'MMM d, yyyy')}
                </span>
                {visibleUsage?.annual_hours && start.slice(0, 4) !== end.slice(0, 4) && (!Object.keys(days).length || total !== previousMinutes) && (
                  <span className="block text-foreground-muted">Counts toward {end.slice(0, 4)} usage</span>
                )}
              </span>
              <input type="number" inputMode="decimal" required min="0" max={dates.length * 24} step="0.01"
                placeholder="0" disabled={saving} value={hours} onChange={e => { setHours(e.target.value); setError('') }}
                className="w-24 rounded-md border border-border bg-page px-2 py-2 text-right" />
            </label>
          ) : dates.map(date => {
            const day = format(date, 'yyyy-MM-dd')
            return (
              <label key={day} className="flex items-center justify-between gap-3 border-b border-border py-2 text-sm">
                {format(date, 'EEE, MMM d')}
                <input type="number" inputMode="decimal" required min="0" max="24" step="0.01"
                  disabled={saving} className="w-24 rounded-md border border-border bg-page px-2 py-2 text-right"
                  value={values[day] ?? ((days[day] ?? 0) / 60).toFixed(2)}
                  onChange={e => setValues({ ...values, [day]: e.target.value })} />
              </label>
            )
          })}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4">
          <p className="text-sm font-medium" aria-live="polite">{(total / 60).toFixed(2)} hours{vacation?.salaried ? ' · Included in salary' : vacation && ` · $${(Math.round(total * cents / 60) / 100).toFixed(2)}`}</p>
          {error && <p role="alert" className="order-first w-full text-sm text-danger">{error}</p>}
          <div className="ml-auto flex justify-end gap-2 text-sm">
            <button type="button" disabled={saving} onClick={onClose} className="rounded-md border border-border px-4 py-2">Cancel</button>
            <button disabled={saving || !dirty} className="rounded-md bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : manualHours ? 'Use daily hours' : onApply ? (!total && dirty ? 'Remove' : 'Apply') : 'Save'}</button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
