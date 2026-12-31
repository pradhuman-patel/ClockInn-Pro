'use client'

import { useEffect, useRef, useState } from 'react'
import { eachDayOfInterval, format, parseISO } from 'date-fns'
import api from '@/lib/api'

interface Props {
  runId: string
  itemId: string
  name: string
  start: string
  end: string
  vacation?: { rate: number | null; previousRate: number | null; perRoom: boolean }
  days: Record<string, number>
  onClose: () => void
  onSaved: () => void
}

export default function DraftHoursDialog({ runId, itemId, name, start, end, days, vacation, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  const [usage, setUsage] = useState<{ annual_hours: number | null; used_minutes: Record<string, number> }>()
  const [usageError, setUsageError] = useState(false)
  const [rate, setRate] = useState(vacation?.rate ? (vacation.rate / 100).toFixed(2) : '')
  const vacationPath = `/admin/payroll/runs/${runId}/items/${itemId}/vacation`
  const isVacation = !!vacation
  useEffect(() => {
    if (!isVacation) return
    api.get(vacationPath).then(res => setUsage(res.data)).catch(() => setUsageError(true))
  }, [isVacation, vacationPath])

  const dates = eachDayOfInterval({ start: parseISO(start), end: parseISO(end) })
  const changes = Object.entries(values).map(([day, value]) => ({
    day, previous_minutes: days[day] ?? 0, minutes: Math.round(Number(value) * 60),
  })).filter(row => row.minutes !== row.previous_minutes)
  const total = Object.values(days).reduce((sum, n) => sum + n, 0)
    + changes.reduce((sum, row) => sum + row.minutes - row.previous_minutes, 0)

  const updated = { ...days }
  changes.forEach(row => { updated[row.day] = row.minutes })
  const cents = Math.round(Number(rate) * 100)
  const dirty = changes.length > 0 || (vacation?.perRoom && total > 0 && cents !== vacation.previousRate)

  async function save() {
    if (saving || !dirty) return
    setSaving(true)
    setError('')
    try {
      if (vacation) {
        await api.put(vacationPath, {
          days: updated, previous_days: days, previous_rate_cents: vacation.previousRate,
          hourly_rate_cents: total && cents ? cents : null,
        })
      } else await api.put(`/admin/payroll/runs/${runId}/items/${itemId}/hours`, { changes })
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
          <p className="mt-1 text-sm text-foreground-muted">Enter paid hours as decimals (7.5 = 7h 30m). Changes apply to this draft only. Original punches stay unchanged.</p>
          {vacation && (
            <div className="mt-2 space-y-1 text-sm">
              {usage && Object.entries(usage.used_minutes).map(([year, minutes]) => (
                <p key={year}>{year} · {(minutes / 60).toFixed(2)} of {usage.annual_hours} hours used in finalized payroll</p>
              ))}
              {usageError && <p>Annual usage unavailable. You can still enter vacation.</p>}
              <p className="text-foreground-muted">Vacation is paid separately and does not count toward overtime.</p>
              {vacation.perRoom ? (
                <label className="flex items-center justify-between">Vacation rate ($/hour)
                  <input type="number" min="0.01" max="10000" step="0.01" required={total > 0} disabled={saving || !total}
                    value={rate} onChange={e => setRate(e.target.value)} className="w-24 rounded-md border border-border bg-page p-2" />
                </label>
              ) : <p>{rate ? '$' + rate + ' per hour' : 'Hourly pay rate required'}</p>}
            </div>
          )}
        </header>
        <div className="min-h-0 overflow-y-auto px-4">
          {dates.map(date => {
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
        <footer className="space-y-3 border-t border-border p-4">
          <p className="text-sm font-medium" aria-live="polite">{(total / 60).toFixed(2)} hours{vacation && ` · $${(Math.round(total * cents / 60) / 100).toFixed(2)} vacation pay`}</p>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-3 text-sm">
            <button type="button" disabled={saving} onClick={onClose} className="rounded-md border border-border px-4 py-2">Cancel</button>
            <button disabled={saving || !dirty} className="rounded-md bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : vacation ? 'Save vacation' : 'Save hours'}</button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
