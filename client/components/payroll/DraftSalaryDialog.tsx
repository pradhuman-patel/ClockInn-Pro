'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import api from '@/lib/api'
import { formatCurrency } from './PaySummary'
import SalaryField from './SalaryField'
import { parseGrossCents } from './reviewTotals'

type Props = {
  runId: string
  item: { id: string; employee_name: string; total_pay_cents: number; pay_rate_cents: number }
  onClose: () => void
  onSaved: () => void
}

export default function DraftSalaryDialog({ runId, item, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [value, setValue] = useState((item.total_pay_cents / 100).toFixed(2))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const cents = parseGrossCents(value)
  const disabled = saving || cents === null || cents === item.total_pay_cents

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (disabled) return
    setSaving(true)
    setError('')
    try {
      await api.put(`/admin/payroll/runs/${runId}/items/${item.id}/salary`, {
        previous_cents: item.total_pay_cents, gross_cents: cents,
      })
      onSaved()
    } catch (err: any) {
      const detail = err.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Could not confirm gross pay. Refresh payroll.')
      setSaving(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="salary-title" onCancel={event => {
      event.preventDefault()
      if (!saving) onClose()
    }} className="w-[calc(100%-2rem)] max-w-sm rounded-lg border border-border bg-surface p-6 text-foreground backdrop:bg-black/40">
      <form onSubmit={save} className="space-y-4">
        <div>
          <h2 id="salary-title" className="text-lg font-semibold tracking-tight">Edit gross pay</h2>
          <p className="break-words text-sm text-foreground-muted">{item.employee_name} · This pay period only</p>
        </div>
        <SalaryField name={item.employee_name} value={value} disabled={saving} onEdit={setValue} />
        {cents === null && <p className="text-sm text-danger" role="alert">Enter a valid amount with up to two decimal places.</p>}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        {cents !== item.pay_rate_cents && (
          <button type="button" disabled={saving} className="text-sm text-accent hover:underline"
            onClick={() => setValue((item.pay_rate_cents / 100).toFixed(2))}>
            Reset to {formatCurrency(item.pay_rate_cents)}
          </button>
        )}
        <div className="flex justify-end gap-2 text-sm font-medium">
          <button type="button" disabled={saving} onClick={onClose} className="rounded-md border border-border px-4 py-2">Cancel</button>
          <button type="submit" disabled={disabled} className="rounded-md bg-accent px-4 py-2 text-white disabled:opacity-50">
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
