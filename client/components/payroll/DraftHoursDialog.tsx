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
  days: Record<string, number>
  onClose: () => void
  onSaved: () => void
}

export default function DraftHoursDialog({ runId, itemId, name, start, end, days, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  const dates = eachDayOfInterval({ start: parseISO(start), end: parseISO(end) })
  const changes = Object.entries(values).map(([day, value]) => ({
    day, previous_minutes: days[day] ?? 0, minutes: Math.round(Number(value) * 60),
  })).filter(row => row.minutes !== row.previous_minutes)
  const total = Object.values(days).reduce((sum, n) => sum + n, 0)
    + changes.reduce((sum, row) => sum + row.minutes - row.previous_minutes, 0)

  async function save() {
    if (saving || !changes.length) return
    setSaving(true)
    setError('')
    try {
      await api.put(`/admin/payroll/runs/${runId}/items/${itemId}/hours`, { changes })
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
          <h2 id="hours-title" className="font-semibold">Edit hours · {name}</h2>
          <p className="mt-1 text-sm text-foreground-muted">Enter paid hours as decimals (7.5 = 7h 30m). Changes apply to this draft only. Original punches stay unchanged.</p>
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
          <p className="text-sm font-medium" aria-live="polite">{(total / 60).toFixed(2)} total hours</p>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-3 text-sm">
            <button type="button" disabled={saving} onClick={onClose} className="rounded-md border border-border px-4 py-2">Cancel</button>
            <button disabled={saving || !changes.length} className="rounded-md bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save hours'}</button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
