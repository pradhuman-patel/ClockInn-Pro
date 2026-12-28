'use client'

import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, Search, X } from 'lucide-react'
import { Button } from './ui/Button'

type Item = { id: string; label: string; price_cents: number }
type Sales = { total: number; cash: number; card: number }
type Previous = {
  end_cash_cents: number | null
  marketplace_sales_cents: number
  marketplace_cash_cents?: number
  marketplace_card_cents?: number
}
type Props = {
  items: Item[]
  cart: (Item & { qty: number })[]
  due: number
  busy: boolean
  onAdjust: (id: string, delta: number) => void
  onClear: () => void
  onPay: () => void
  sales: Sales
  previous: Previous | null
}

const money = (cents: number) => '$' + (cents / 100).toFixed(2)
const stepClass = 'grid size-10 place-items-center rounded-md border border-border hover:bg-border-subtle disabled:opacity-50'

function ShiftTotals({ title, sales }: { title: string; sales: Sales }) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        <span className="text-lg font-semibold">{money(sales.total)}</span>
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-foreground-muted">
        <div className="flex gap-2"><dt>Cash</dt><dd>{money(sales.cash)}</dd></div>
        <div className="flex gap-2"><dt>Card</dt><dd>{money(sales.card)}</dd></div>
      </dl>
    </div>
  )
}

export function Marketplace({ items, cart, due, busy, onAdjust, onClear, onPay, sales, previous }: Props) {
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const matches = items.filter(item => item.label.toLowerCase().includes(filter))
  const quantities = new Map(cart.map(row => [row.id, row.qty]))
  const units = cart.reduce((sum, row) => sum + row.qty, 0)

  return (
    <section aria-label="Marketplace" className="space-y-6 border-y border-border py-6 text-foreground tabular-nums">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-8">
        <div className="min-w-0">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">Marketplace</h2>
            <div className="relative w-full sm:w-60">
              <Search aria-hidden size={16} className="absolute left-3 top-3.5 text-foreground-muted" />
              <input type="search" aria-label="Search items" placeholder="Search items"
                value={query} onChange={event => setQuery(event.target.value)}
                className="h-11 w-full rounded-md border border-border bg-surface pl-9 pr-3 text-sm placeholder:text-foreground-muted" />
            </div>
          </div>
          <div className="grid max-h-[46dvh] grid-cols-2 gap-2 overflow-y-auto p-1 sm:grid-cols-3 sm:gap-3 lg:max-h-[28rem]">
            {matches.map(item => {
              const qty = quantities.get(item.id) || 0
              return (
                <button type="button" key={item.id} disabled={busy}
                  aria-label={`Add ${item.label}, ${money(item.price_cents)}`}
                  onClick={() => onAdjust(item.id, 1)}
                  className={`flex min-h-24 min-w-0 flex-col justify-between gap-3 rounded-lg border p-3 text-left text-sm hover:border-foreground-muted active:bg-border-subtle disabled:cursor-wait sm:p-4 ${qty ? 'border-accent bg-accent/5' : 'border-border bg-surface'}`}>
                  <span className="w-full font-medium [overflow-wrap:anywhere]">{item.label}</span>
                  <span className="flex w-full flex-wrap items-center justify-between gap-1 text-foreground-muted">
                    {money(item.price_cents)}
                    {qty ? <span className="font-semibold text-accent">× {qty}</span> : <Plus size={16} aria-hidden />}
                  </span>
                </button>
              )
            })}
          </div>
          {!matches.length && (
            <div className="space-y-3 py-8 text-center text-sm">
              <p role="status">No matching items</p>
              <Button variant="secondary" onClick={() => setQuery('')}>Clear search</Button>
            </div>
          )}
        </div>

        <section aria-label="Current cart" aria-busy={busy} className="min-w-0 rounded-lg border border-border bg-surface px-4 pb-4 sm:px-5 sm:pb-5">
          <div className="flex min-h-14 items-center justify-between border-b border-border">
            <h3 className="font-semibold">Cart <span className="ml-1 font-normal text-foreground-muted">{units}</span></h3>
            {cart.length > 0 && <button type="button" disabled={busy} onClick={onClear}
              className="min-h-11 text-sm text-foreground-muted hover:text-danger">Clear cart</button>}
          </div>
          {cart.length === 0 ? (
            <p className="py-8 text-center text-sm text-foreground-muted">Select an item to start a sale.</p>
          ) : (
            <ul className="max-h-[38dvh] divide-y divide-border overflow-y-auto">
              {cart.map(row => (
                <li key={row.id} className="space-y-2 py-3 text-sm">
                  <div className="flex items-start justify-between gap-2 font-medium">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{row.label}</span>
                    <span>{money(row.qty * row.price_cents)}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-foreground-muted">{money(row.price_cents)} each</span>
                    <div className="flex items-center gap-2">
                      <button type="button" className={stepClass} disabled={busy} aria-label={`Remove one ${row.label}`} onClick={() => onAdjust(row.id, -1)}><Minus size={16} /></button>
                      <span className="min-w-5 text-center">{row.qty}</span>
                      <button type="button" className={stepClass} disabled={busy} aria-label={`Add one ${row.label}`} onClick={() => onAdjust(row.id, 1)}><Plus size={16} /></button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div aria-live="polite" aria-atomic="true" className="flex items-baseline justify-between border-t border-border py-4">
            <span className="text-sm font-medium">Total due</span>
            <strong className="text-2xl font-semibold tracking-tight">{money(due)}</strong>
          </div>
          <Button size="lg" className="w-full" disabled={busy || due <= 0} onClick={onPay}>Take payment</Button>
        </section>
      </div>
      <div className="grid gap-6 border-t border-border pt-5 sm:grid-cols-2 sm:gap-10">
        <ShiftTotals title="This shift" sales={sales} />
        {previous ? (
          <div>
            <ShiftTotals title="Last shift" sales={{ total: previous.marketplace_sales_cents, cash: previous.marketplace_cash_cents ?? 0, card: previous.marketplace_card_cents ?? 0 }} />
            <p className="mt-2 text-sm text-foreground-muted">Drawer balance {previous.end_cash_cents == null ? '—' : money(previous.end_cash_cents)}</p>
          </div>
        ) : <p className="text-sm text-foreground-muted">No previous shift yet.</p>}
      </div>
    </section>
  )
}

type PaymentProps = {
  due: number
  cash: string
  card: string
  onCash: (value: string) => void
  onCard: (value: string) => void
  allCash: () => void
  allCard: () => void
  error: string | null
  pending: boolean
  cancel: () => void
  confirm: () => void
}

export function PaymentDialog({ due, cash, card, onCash, onCard, allCash, allCard, error, pending, cancel, confirm }: PaymentProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const field = 'mt-2 h-12 w-full rounded-md border border-border bg-page px-3 text-base tabular-nums'
  return (
    <dialog ref={ref} aria-labelledby="payment-title" onCancel={event => { event.preventDefault(); if (!pending) cancel() }}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-lg border border-border bg-surface p-5 text-foreground backdrop:bg-black/40 sm:p-6">
      <div className="flex items-center justify-between">
        <h2 id="payment-title" className="text-xl font-semibold">Take payment</h2>
        <button type="button" aria-label="Close payment" disabled={pending} onClick={cancel} className="grid size-10 place-items-center rounded-md hover:bg-border-subtle"><X size={18} /></button>
      </div>
      <div className="my-5 flex items-baseline justify-between border-y border-border py-4">
        <span className="text-sm">Total due</span><strong className="text-2xl font-semibold">{money(due)}</strong>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Button variant="secondary" disabled={pending} onClick={allCash}>All cash</Button>
        <Button variant="secondary" disabled={pending} onClick={allCard}>All card</Button>
        <label className="text-sm font-medium">Cash ($)
          <input autoFocus type="number" inputMode="decimal" step="0.01" min="0" value={cash} disabled={pending}
            onChange={e => onCash(e.target.value)} className={field} />
        </label>
        <label className="text-sm font-medium">Card ($)
          <input type="number" inputMode="decimal" step="0.01" min="0" value={card} disabled={pending}
            onChange={e => onCard(e.target.value)} className={field} />
        </label>
      </div>
      <p className="mt-3 text-sm text-foreground-muted">For a split payment, enter one amount. The other fills automatically.</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" disabled={pending} onClick={cancel}>Cancel</Button>
        <Button loading={pending} onClick={confirm}>{pending ? 'Recording…' : 'Confirm sale'}</Button>
      </div>
    </dialog>
  )
}
