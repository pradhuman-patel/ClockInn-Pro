'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import ConfirmationDialog from '@/components/ConfirmationDialog'
import { Marketplace, PaymentDialog } from './Marketplace'
import { InfoTip } from '@/components/ui/InfoTip'
import api from '@/lib/api'
import type { User } from '@/lib/auth'
import { addDays, format, parseISO } from 'date-fns'
import { toTime12h } from '@/lib/time'

type TimeEntry = {
  id: string
  clock_in_at: string
  clock_out_at: string | null
  clock_in_at_local?: string | null
  clock_out_at_local?: string | null
  rounded_hours?: number | null
  status?: string
}

type UpcomingShift = {
  id: string
  shift_date: string
  start_time: string
  end_time: string
  status: string
}

type MarketplaceCartRow = {
  id: string
  label: string
  price_cents: number
  qty: number
}

type MarketplaceSaleRow = {
  id: string
  label: string
  price_cents: number
  qty: number
  cash_qty?: number
  card_qty?: number
  payment?: 'cash' | 'card'
}

type LastShiftSummary = {
  employee_name?: string
  is_own_shift?: boolean
  start_cash_cents: number
  end_cash_cents: number | null
  collected_cash_cents: number | null
  drop_amount_cents: number | null
  marketplace_sales_cents: number
  marketplace_cash_cents?: number
  marketplace_card_cents?: number
  units_sold: number
  marketplace_sales?: MarketplaceSaleRow[]
  delta_cents: number | null
  clock_in_at: string | null
  clock_out_at: string | null
  ended_at: string | null
}

type ActiveDrawerInfo = {
  employee_id: string
  employee_name: string
  is_mine: boolean
}

type MarketplaceState = {
  marketplace_enabled?: boolean
  items: { id: string; label: string; price_cents: number }[]
  sales: MarketplaceSaleRow[]
  cart?: MarketplaceCartRow[]
  cart_total_cents?: number
  cart_units?: number
  total_cents: number
  cash_cents?: number
  card_cents?: number
  units_sold?: number
  start_cash_cents?: number | null
  last_shift?: LastShiftSummary | null
  active_drawer?: ActiveDrawerInfo | null
  clocked_in: boolean
}

function CashInfoLabel({
  label,
  hint,
  required = false,
}: {
  label: string
  hint: string
  required?: boolean
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="text-sm font-medium text-slate-700">
        {label}
        {required && <span className="ml-0.5 text-red-500">*</span>}
      </span>
      <InfoTip content={hint} label={`About ${label}`} />
    </div>
  )
}

interface PunchInOutPanelProps {
  user: User
  /** Tighter layout for embedding on the dashboard */
  compact?: boolean
}

export default function PunchInOutPanel({ user, compact = false }: PunchInOutPanelProps) {
  const [currentStatus, setCurrentStatus] = useState<'in' | 'out' | null>(null)
  const [entries, setEntries] = useState<TimeEntry[]>([])
  const [shifts, setShifts] = useState<UpcomingShift[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingList, setLoadingList] = useState(true)
  const [loadingSchedule, setLoadingSchedule] = useState(true)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cashDrawerRequired, setCashDrawerRequired] = useState(false)
  const [officePunchIn, setOfficePunchIn] = useState(false)
  const [geofenceRequired, setGeofenceRequired] = useState(false)
  const [cashAmount, setCashAmount] = useState('')
  const [currentCashAmount, setCurrentCashAmount] = useState('')
  const [dropAmount, setDropAmount] = useState('')
  const [marketplace, setMarketplace] = useState<MarketplaceState | null>(null)
  const [marketplaceBusyId, setMarketplaceBusyId] = useState<string | null>(null)
  const [finalizingPayment, setFinalizingPayment] = useState(false)
  const [showPayDialog, setShowPayDialog] = useState(false)
  const [payCashAmount, setPayCashAmount] = useState('')
  const [payCardAmount, setPayCardAmount] = useState('')
  const [payError, setPayError] = useState<string | null>(null)
  const [cashError, setCashError] = useState<string | null>(null)
  const [showCashDialog, setShowCashDialog] = useState(false)
  const [showPunchConfirm, setShowPunchConfirm] = useState(false)
  const [punchConfirmAfterCash, setPunchConfirmAfterCash] = useState(false)
  const [pendingPunch, setPendingPunch] = useState(false)
  /** When true, punch payload includes cash amounts (this user owns/activates the drawer). */
  const [includeCashOnPunch, setIncludeCashOnPunch] = useState(false)
  /** Shown when clocking in while another FD already has the drawer open. */
  const [drawerActiveNote, setDrawerActiveNote] = useState<string | null>(null)
  const [location, setLocation] = useState<{ latitude: string; longitude: string } | null>(null)
  const [locationLoading, setLocationLoading] = useState(false)
  const [clockNow, setClockNow] = useState(() => new Date())
  const [activeClockInAt, setActiveClockInAt] = useState<string | null>(null)

  useEffect(() => {
    const id = setInterval(() => setClockNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  const fetchMarketplace = useCallback(async () => {
    if (user.role !== 'FRONTDESK') {
      setMarketplace(null)
      return
    }
    try {
      const res = await api.get('/cash-drawer/marketplace')
      setMarketplace(res.data as MarketplaceState)
    } catch {
      setMarketplace(null)
    }
  }, [user.role])

  // Keep marketplace + last-shift summary fresh for Front Desk
  useEffect(() => {
    if (user.role !== 'FRONTDESK') return
    void fetchMarketplace()
    const onFocus = () => void fetchMarketplace()
    window.addEventListener('focus', onFocus)
    const id = window.setInterval(() => {
      if (currentStatus === 'in') void fetchMarketplace()
    }, 15000)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.clearInterval(id)
    }
  }, [user.role, currentStatus, fetchMarketplace])

  const fetchStatusAndEntries = useCallback(async () => {
    try {
      const res = await api.get('/time/my?limit=7')
      const list = (res.data?.entries ?? []).slice(0, 7)
      const hasOpen = list.length > 0 && !list[0].clock_out_at
      setCurrentStatus(hasOpen ? 'in' : 'out')
      setActiveClockInAt(hasOpen ? list[0].clock_in_at : null)
      setEntries(list)
      if (user.role === 'FRONTDESK') {
        void fetchMarketplace()
      }
    } catch {
      setEntries([])
      setCurrentStatus('out')
      setActiveClockInAt(null)
    } finally {
      setLoadingList(false)
    }
  }, [fetchMarketplace, user.role])

  const fetchUpcomingShifts = useCallback(async () => {
    setLoadingSchedule(true)
    try {
      const todayStr = format(new Date(), 'yyyy-MM-dd')
      // Inclusive 7-day window: today through today+6
      const end = format(addDays(new Date(), 6), 'yyyy-MM-dd')
      const res = await api.get(`/shifts?start_date=${todayStr}&end_date=${end}`)
      const list = (res.data || []) as UpcomingShift[]
      // Today first, then upcoming days (chronological)
      const sorted = [...list]
        .filter((s) => s.shift_date >= todayStr)
        .sort((a, b) => {
          if (a.shift_date !== b.shift_date) return a.shift_date.localeCompare(b.shift_date)
          return (a.start_time || '').localeCompare(b.start_time || '')
        })
      setShifts(sorted.slice(0, 7))
    } catch {
      setShifts([])
    } finally {
      setLoadingSchedule(false)
    }
  }, [])

  useEffect(() => {
    if (!navigator.geolocation) return
    setLocationLoading(true)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocation({
          latitude: position.coords.latitude.toString(),
          longitude: position.coords.longitude.toString(),
        })
        setLocationLoading(false)
      },
      () => setLocationLoading(false),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    )
  }, [])

  const applyCompanySettings = useCallback(
    (settings: Record<string, unknown>) => {
      const cashEnabled = settings.cash_drawer_enabled === true
      const requiredForAll = settings.cash_drawer_required_for_all === true
      const requiredRoles = (settings.cash_drawer_required_roles as string[] | undefined) || [
        'FRONTDESK',
      ]
      const cashRequired =
        cashEnabled && (requiredForAll || requiredRoles.includes(user.role))
      setCashDrawerRequired(cashRequired)
      setOfficePunchIn(settings.portal_office_punch_in === true)
      setGeofenceRequired(settings.geofence_enabled === true)
      return cashRequired
    },
    [user.role],
  )

  const refreshPunchSettings = useCallback(async (): Promise<boolean> => {
    try {
      const companyRes = await api.get('/company/info')
      return applyCompanySettings(companyRes.data?.settings || {})
    } catch {
      // Keep last known cash requirement — don't silently disable it
      return cashDrawerRequired
    }
  }, [applyCompanySettings, cashDrawerRequired])

  useEffect(() => {
    const load = async () => {
      try {
        const companyRes = await api.get('/company/info')
        applyCompanySettings(companyRes.data?.settings || {})
      } catch {
        // Retry once after a short delay (covers access-token refresh races)
        try {
          await new Promise((r) => setTimeout(r, 400))
          const companyRes = await api.get('/company/info')
          applyCompanySettings(companyRes.data?.settings || {})
        } catch {
          // FRONTDESK commonly requires cash; prefer prompting over a blind 400
          if (user.role === 'FRONTDESK') {
            setCashDrawerRequired(true)
          }
        }
      }
      await fetchStatusAndEntries()
      await fetchUpcomingShifts()
    }
    void load()
  }, [user.role, applyCompanySettings, fetchStatusAndEntries, fetchUpcomingShifts])

  const getCurrentLocation = (): Promise<{ latitude: string; longitude: string; accuracy: number; captured_at: string } | null> => {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(null)
        return
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          resolve({
            accuracy: position.coords.accuracy,
            captured_at: new Date(position.timestamp).toISOString(),
            latitude: position.coords.latitude.toString(),
            longitude: position.coords.longitude.toString(),
          })
        },
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 },
      )
    })
  }

  const catalogItems = marketplace?.items || []
  const marketplaceEnabled = marketplace?.marketplace_enabled !== false
  const marketplaceConfigured = marketplaceEnabled && catalogItems.length > 0
  const cartRows: MarketplaceCartRow[] = marketplace?.cart || []
  const cartTotalCents =
    marketplace?.cart_total_cents ??
    cartRows.reduce((sum, row) => sum + row.qty * row.price_cents, 0)
  const marketplaceTotalCents = marketplace?.total_cents ?? 0
  const marketplaceCashCents = marketplace?.cash_cents ?? 0
  const marketplaceCardCents = marketplace?.card_cents ?? 0
  const lastShift = marketplace?.last_shift ?? null
  const expectedStartCashCents =
    lastShift?.end_cash_cents != null ? lastShift.end_cash_cents : null
  const enteredStartCashCents = (() => {
    const n = parseFloat(cashAmount)
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null
  })()
  const startCashMismatch =
    currentStatus === 'out' &&
    expectedStartCashCents != null &&
    enteredStartCashCents != null &&
    enteredStartCashCents !== expectedStartCashCents
  /** Prefill drop = current − starting; after drop = current − drop */
  const startCashForEndCents = marketplace?.start_cash_cents ?? 0

  useEffect(() => {
    if (currentStatus !== 'in') return
    const current = parseFloat(currentCashAmount)
    if (!Number.isFinite(current) || current < 0) {
      setDropAmount('')
      return
    }
    const suggestedCents = Math.max(0, Math.round(current * 100) - startCashForEndCents)
    setDropAmount((suggestedCents / 100).toFixed(2))
  }, [currentStatus, currentCashAmount, startCashForEndCents])

  const autoEndCashCents = useMemo(() => {
    if (currentStatus !== 'in') return null
    const current = parseFloat(currentCashAmount)
    const drop = parseFloat(dropAmount)
    if (!Number.isFinite(current) || current < 0) return null
    if (!Number.isFinite(drop) || drop < 0) return null
    if (drop > current) return null
    return Math.max(0, Math.round(current * 100) - Math.round(drop * 100))
  }, [currentStatus, currentCashAmount, dropAmount])

  useEffect(() => {
    if (currentStatus !== 'in') return
    if (autoEndCashCents == null) {
      setCashAmount('')
      return
    }
    setCashAmount((autoEndCashCents / 100).toFixed(2))
  }, [currentStatus, autoEndCashCents])
  const todayDateStr = format(new Date(), 'yyyy-MM-dd')

  const ownsActiveDrawer = Boolean(
    marketplace?.active_drawer?.is_mine || marketplace?.clocked_in
  )
  const drawerHeldByOther =
    marketplace?.active_drawer && !marketplace.active_drawer.is_mine
      ? marketplace.active_drawer.employee_name
      : null

  const formatCurrencyCents = (cents: number) => `$${(cents / 100).toFixed(2)}`

  const executePunch = useCallback(async () => {
    setError(null)
    setMessage(null)
    setLoading(true)
    setShowCashDialog(false)
    try {
      const currentLocation = await getCurrentLocation()
      setLocation(currentLocation)
      if ((geofenceRequired || (officePunchIn && currentStatus === 'out')) && !currentLocation) {
        setError('Location is required to punch at the office. Please enable location access and try again.')
        setLoading(false)
        return
      }
      const cashStartCents =
        includeCashOnPunch && cashDrawerRequired && currentStatus === 'out'
          ? Math.round(parseFloat(cashAmount || '0') * 100)
          : undefined
      const cashEndCents =
        includeCashOnPunch && cashDrawerRequired && currentStatus === 'in'
          ? Math.round(parseFloat(cashAmount || '0') * 100)
          : undefined
      const currentCashCents =
        includeCashOnPunch && cashDrawerRequired && currentStatus === 'in'
          ? Math.round(parseFloat(currentCashAmount || '0') * 100)
          : undefined
      const dropAmountCents =
        includeCashOnPunch && cashDrawerRequired && currentStatus === 'in'
          ? Math.round(parseFloat(dropAmount || '0') * 100)
          : undefined
      const marketplaceSalesCents =
        includeCashOnPunch &&
        cashDrawerRequired &&
        currentStatus === 'in' &&
        marketplaceConfigured
          ? marketplaceTotalCents
          : undefined
      const res = await api.post('/time/punch-me-simple', {
        cash_start_cents: cashStartCents,
        cash_end_cents: cashEndCents,
        current_cash_cents: currentCashCents,
        drop_amount_cents: dropAmountCents,
        beverages_cash_cents: marketplaceSalesCents,
        action: currentStatus === 'in' ? 'out' : 'in',
        request_id: globalThis.crypto?.randomUUID?.(),
        accuracy: currentLocation?.accuracy,
        captured_at: currentLocation?.captured_at,
        latitude: currentLocation?.latitude,
        longitude: currentLocation?.longitude,
      })
      const entry = res.data
      if (entry.clock_out_at) {
        setMessage(`Clocked out at ${format(new Date(entry.clock_out_at), 'MMM d, h:mm a')}`)
        setCurrentStatus('out')
        setActiveClockInAt(null)
      } else {
        const joinNote = drawerActiveNote
          ? ` Cash drawer is already activated by ${drawerActiveNote}.`
          : ''
        setMessage(
          `Clocked in at ${format(new Date(entry.clock_in_at), 'MMM d, h:mm a')}.${joinNote}`
        )
        setCurrentStatus('in')
        setActiveClockInAt(entry.clock_in_at)
      }
      setCashAmount('')
      setCurrentCashAmount('')
      setDropAmount('')
      setCashError(null)
      setPendingPunch(false)
      setIncludeCashOnPunch(false)
      setDrawerActiveNote(null)
      await fetchStatusAndEntries()
      setTimeout(() => setMessage(null), 5000)
    } catch (err: unknown) {
      const ax = err as {
        response?: { data?: { detail?: string | { message?: string } | Array<{ msg?: string }> } }
      }
      const detail = ax.response?.data?.detail
      let errorMessage = 'Punch failed. Please try again.'
      if (typeof detail === 'string') {
        errorMessage = detail
      } else if (Array.isArray(detail)) {
        errorMessage = detail.map((d) => d.msg).filter(Boolean).join(' ') || errorMessage
      } else if (detail && typeof detail === 'object' && typeof detail.message === 'string') {
        errorMessage = detail.message
      }
      if (errorMessage.toLowerCase().includes('already activated')) {
        const match = errorMessage.match(/activated by ([^.]+)/i)
        setIncludeCashOnPunch(false)
        setDrawerActiveNote(match?.[1]?.trim() || 'another employee')
        setPendingPunch(true)
        setShowCashDialog(false)
        setPunchConfirmAfterCash(false)
        setShowPunchConfirm(true)
        setError(null)
      } else if (errorMessage.toLowerCase().includes('cash')) {
        setCashDrawerRequired(true)
        setIncludeCashOnPunch(true)
        setPendingPunch(true)
        setShowCashDialog(true)
        setCashAmount('')
        setCurrentCashAmount('')
        setDropAmount('')
        setCashError(null)
        setError(null)
      } else {
        setError(errorMessage)
        setPendingPunch(false)
        setShowCashDialog(false)
      }
    } finally {
      setLoading(false)
    }
  }, [
    geofenceRequired,
    officePunchIn,
    cashDrawerRequired,
    includeCashOnPunch,
    drawerActiveNote,
    currentStatus,
    cashAmount,
    currentCashAmount,
    dropAmount,
    marketplaceConfigured,
    marketplaceTotalCents,
    fetchStatusAndEntries,
  ])

  const handlePunch = async () => {
    if (loading || showPunchConfirm || showCashDialog || showPayDialog) return
    setError(null)
    setMessage(null)
    setDrawerActiveNote(null)
    setIncludeCashOnPunch(false)
    if (
      currentStatus === 'in' &&
      user.role === 'FRONTDESK' &&
      cartTotalCents > 0
    ) {
      setError('Finish or clear the current cart before clocking out.')
      return
    }
    // Refresh settings so cash drawer prompt isn't skipped after a failed company/info load
    const cashRequired = await refreshPunchSettings()
    if (cashRequired) {
      let needsCashEntry = true
      let activeByOther: string | null = null
      try {
        const res = await api.get('/cash-drawer/active')
        const active = res.data?.active_drawer as ActiveDrawerInfo | null | undefined
        const owns = Boolean(res.data?.owns_active_drawer)
        if (currentStatus === 'out') {
          // Clock-in: skip cash if another employee already activated the drawer
          if (active && !active.is_mine) {
            needsCashEntry = false
            activeByOther = active.employee_name || 'another employee'
          }
        } else {
          // Clock-out: only drawer owner enters ending cash
          needsCashEntry = owns
        }
      } catch {
        // Fall back to requiring cash when status cannot be loaded
        needsCashEntry = true
      }

      if (!needsCashEntry) {
        setPendingPunch(true)
        setIncludeCashOnPunch(false)
        if (activeByOther) {
          setDrawerActiveNote(activeByOther)
        }
        setPunchConfirmAfterCash(false)
        setShowPunchConfirm(true)
        return
      }

      setPendingPunch(true)
      setIncludeCashOnPunch(true)
      setShowCashDialog(true)
      setCashAmount('')
      setCurrentCashAmount('')
      setDropAmount('')
      setCashError(null)
      // Always refresh last-shift balance before clock-in / sales total before clock-out
      if (user.role === 'FRONTDESK') {
        void fetchMarketplace()
      }
      return
    }
    setPunchConfirmAfterCash(false)
    setShowPunchConfirm(true)
  }

  const confirmPunchIntent = () => {
    setShowPunchConfirm(false)
    setPunchConfirmAfterCash(false)
    void executePunch()
  }

  const cancelPunchConfirm = () => {
    setShowPunchConfirm(false)
    if (punchConfirmAfterCash) {
      setPunchConfirmAfterCash(false)
      setPendingPunch(true)
      setShowCashDialog(true)
    } else {
      setPendingPunch(false)
      setIncludeCashOnPunch(false)
      setDrawerActiveNote(null)
    }
  }

  const adjustCartQty = async (itemId: string, delta: number) => {
    if (marketplaceBusyId) return
    const prev = marketplace
    if (prev) {
      const existing = [...(prev.cart || [])]
      const idx = existing.findIndex((r) => r.id === itemId)
      const catalog = (prev.items || []).find((i) => i.id === itemId)
      if (idx >= 0) {
        const nextQty = Math.max(0, existing[idx].qty + delta)
        if (nextQty === 0) existing.splice(idx, 1)
        else existing[idx] = { ...existing[idx], qty: nextQty }
      } else if (delta > 0 && catalog) {
        existing.push({
          id: catalog.id,
          label: catalog.label,
          price_cents: catalog.price_cents,
          qty: delta,
        })
      }
      const cart_total_cents = existing.reduce((s, r) => s + r.qty * r.price_cents, 0)
      setMarketplace({
        ...prev,
        cart: existing,
        cart_total_cents,
        cart_units: existing.reduce((s, r) => s + r.qty, 0),
      })
    }
    setMarketplaceBusyId(itemId)
    try {
      const res = await api.put('/cash-drawer/marketplace/cart', {
        item_id: itemId,
        delta,
      })
      setMarketplace(res.data as MarketplaceState)
    } catch {
      if (prev) setMarketplace(prev)
      setError('Could not update cart. Try again.')
    } finally {
      setMarketplaceBusyId(null)
    }
  }

  const clearCart = async () => {
    if (marketplaceBusyId || finalizingPayment) return
    const prev = marketplace
    setMarketplaceBusyId('clear')
    try {
      const res = await api.delete('/cash-drawer/marketplace/cart')
      setMarketplace(res.data as MarketplaceState)
    } catch {
      if (prev) setMarketplace(prev)
      setError('Could not clear cart.')
    } finally {
      setMarketplaceBusyId(null)
    }
  }

  const openPayDialog = () => {
    if (cartTotalCents <= 0) {
      setError('Add items to the cart before taking payment.')
      return
    }
    // Default: all cash (front desk can edit for split / all card)
    setPayCashAmount((cartTotalCents / 100).toFixed(2))
    setPayCardAmount('0.00')
    setPayError(null)
    setShowPayDialog(true)
  }

  const setPayAllCash = () => {
    setPayCashAmount((cartTotalCents / 100).toFixed(2))
    setPayCardAmount('0.00')
    setPayError(null)
  }

  const setPayAllCard = () => {
    setPayCashAmount('0.00')
    setPayCardAmount((cartTotalCents / 100).toFixed(2))
    setPayError(null)
  }

  const onPayCashChange = (value: string) => {
    setPayCashAmount(value)
    setPayError(null)
    const cash = Math.round(parseFloat(value || '0') * 100)
    if (!Number.isFinite(cash) || cash < 0) return
    const remainder = Math.max(0, cartTotalCents - cash)
    setPayCardAmount((remainder / 100).toFixed(2))
  }

  const onPayCardChange = (value: string) => {
    setPayCardAmount(value)
    setPayError(null)
    const card = Math.round(parseFloat(value || '0') * 100)
    if (!Number.isFinite(card) || card < 0) return
    const remainder = Math.max(0, cartTotalCents - card)
    setPayCashAmount((remainder / 100).toFixed(2))
  }

  const confirmPay = async () => {
    if (finalizingPayment || marketplaceBusyId) return
    const cashDollars = parseFloat(payCashAmount || '0')
    const cardDollars = parseFloat(payCardAmount || '0')
    if (!Number.isFinite(cashDollars) || cashDollars < 0) {
      setPayError('Enter a valid cash amount')
      return
    }
    if (!Number.isFinite(cardDollars) || cardDollars < 0) {
      setPayError('Enter a valid card amount')
      return
    }
    const cash_cents = Math.round(cashDollars * 100)
    const card_cents = Math.round(cardDollars * 100)
    if (cash_cents + card_cents !== cartTotalCents) {
      setPayError(
        `Cash + card must equal cart total ($${(cartTotalCents / 100).toFixed(2)})`
      )
      return
    }
    if (cash_cents === 0 && card_cents === 0) {
      setPayError('Enter a payment amount')
      return
    }
    setFinalizingPayment(true)
    setPayError(null)
    try {
      const res = await api.post('/cash-drawer/marketplace/finalize', {
        cash_cents,
        card_cents,
      })
      setMarketplace(res.data as MarketplaceState)
      setShowPayDialog(false)
      const parts: string[] = []
      if (cash_cents > 0) parts.push(`Cash ${formatCurrencyCents(cash_cents)}`)
      if (card_cents > 0) parts.push(`Card ${formatCurrencyCents(card_cents)}`)
      setMessage(`Sale recorded · ${parts.join(' + ')}`)
    } catch (e: unknown) {
      const msg =
        (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail ||
        'Could not finalize payment'
      setPayError(typeof msg === 'string' ? msg : 'Could not finalize payment')
    } finally {
      setFinalizingPayment(false)
    }
  }

  const handleCashDialogSubmit = () => {
    if (currentStatus === 'out') {
      const cashValue = parseFloat(cashAmount)
      if (isNaN(cashValue) || cashValue < 0) {
        setCashError('Please enter a valid cash amount')
        return
      }
    } else {
      const currentValue = parseFloat(currentCashAmount)
      if (isNaN(currentValue) || currentValue < 0) {
        setCashError('Please enter the current cash in drawer')
        return
      }
      const dropValue = parseFloat(dropAmount)
      if (isNaN(dropValue) || dropValue < 0) {
        setCashError('Please enter a valid drop amount')
        return
      }
      if (dropValue > currentValue) {
        setCashError('Drop amount cannot exceed current cash in drawer')
        return
      }
      if (autoEndCashCents == null || autoEndCashCents < 0) {
        setCashError('Enter current cash and drop to calculate cash after drop')
        return
      }
    }
    setCashError(null)
    setShowCashDialog(false)
    setIncludeCashOnPunch(true)
    setPunchConfirmAfterCash(true)
    setShowPunchConfirm(true)
  }

  const handleCashDialogCancel = () => {
    setShowCashDialog(false)
    setPendingPunch(false)
    setPunchConfirmAfterCash(false)
    setIncludeCashOnPunch(false)
    setDrawerActiveNote(null)
    setCashAmount('')
    setCurrentCashAmount('')
    setDropAmount('')
    setCashError(null)
  }

  const formatTime = (entry: TimeEntry, field: 'clock_in_at' | 'clock_out_at') => {
    const raw = entry[field]
    if (!raw) return '—'
    const local = field === 'clock_in_at' ? entry.clock_in_at_local : entry.clock_out_at_local
    if (local) {
      const parts = local.split(' ')
      return parts.length >= 2 ? parts[1].substring(0, 5) : format(new Date(raw), 'HH:mm')
    }
    return format(new Date(raw), 'h:mm a')
  }

  const formatDate = (entry: TimeEntry) => {
    if (entry.clock_in_at_local) {
      const parts = entry.clock_in_at_local.split(' ')
      return parts[0] || format(new Date(entry.clock_in_at), 'MMM d, yyyy')
    }
    return format(new Date(entry.clock_in_at), 'MMM d, yyyy')
  }

  const formatShiftTime = (timeStr: string) => {
    const t = toTime12h(timeStr)
    const m = String(t.minute).padStart(2, '0')
    return `${t.hour12}:${m} ${t.ampm}`
  }

  const formatShiftHours = (start: string, end: string) => {
    const parseMins = (t: string) => {
      const [h, m] = t.split(':').map(Number)
      if (Number.isNaN(h) || Number.isNaN(m)) return null
      return h * 60 + m
    }
    const startMins = parseMins(start)
    let endMins = parseMins(end)
    if (startMins == null || endMins == null) return null
    if (endMins <= startMins) endMins += 24 * 60
    const hours = (endMins - startMins) / 60
    return `${hours.toFixed(1)}h`
  }

  const formatElapsed = (clockInAt: string, now: Date) => {
    const start = new Date(clockInAt).getTime()
    if (Number.isNaN(start)) return '0:00:00'
    const totalSec = Math.max(0, Math.floor((now.getTime() - start) / 1000))
    const hours = Math.floor(totalSec / 3600)
    const minutes = Math.floor((totalSec % 3600) / 60)
    const seconds = totalSec % 60
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${hours}:${pad(minutes)}:${pad(seconds)}`
  }

  return (
    <div className="space-y-4">
      {!compact && (
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Punch In / Out</h2>
          <p className="mt-0.5 text-sm text-slate-500">Clock in or out and review your day</p>
        </div>
      )}

      {officePunchIn && currentStatus === 'out' ? (
        <p className="text-sm text-foreground">Connect to the office network and enable location access to punch in.</p>
      ) : geofenceRequired && (
        <p className="rounded-lg border border-amber-200/80 bg-amber-50/90 px-3 py-2 text-sm text-amber-800">
          Punch in/out is only allowed when you are at the office.
        </p>
      )}

      {/* Top row — Punch in / out */}
      <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-none">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-5">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-[0.14em] text-foreground-subtle">Punch in / out</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              {currentStatus === 'in' ? (
                <div className="flex items-center gap-2">
                  <span className="relative flex h-2 w-2">
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                  </span>
                  <span className="text-lg font-semibold tracking-tight text-foreground">Clocked in</span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-slate-300" />
                  <span className="text-lg font-semibold tracking-tight text-foreground">Clocked out</span>
                </div>
              )}
              {currentStatus === 'in' && activeClockInAt ? (
                <span className="text-sm font-medium tabular-nums text-emerald-700" title="Time since clock in">
                  {formatElapsed(activeClockInAt, clockNow)}
                </span>
              ) : null}
              <span
                className={`text-xs ${
                  locationLoading ? 'text-foreground-muted' : location ? 'text-emerald-600' : 'text-amber-600'
                }`}
              >
                {locationLoading ? 'Finding you…' : location ? 'At location' : 'No location'}
              </span>
            </div>
          </div>

          {currentStatus === 'in' ? (
            <button
              type="button"
              onClick={handlePunch}
              disabled={loading || showPunchConfirm || showCashDialog}
              className="w-full shrink-0 rounded-lg bg-slate-900 px-6 py-3 text-sm font-semibold text-white transition-all hover:bg-slate-800 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-surface-elevated disabled:text-foreground-muted sm:w-auto sm:min-w-[140px]"
            >
              {loading ? 'Processing…' : 'Clock out'}
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePunch}
              disabled={loading || showPunchConfirm || showCashDialog || currentStatus === null}
              className="w-full shrink-0 rounded-lg bg-accent px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-accent-hover active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-surface-elevated disabled:text-foreground-muted sm:w-auto sm:min-w-[140px]"
            >
              {loading ? 'Processing…' : 'Clock in'}
            </button>
          )}
        </div>
      </div>

      {message && (
        <div role="status" className="rounded-md border border-emerald-600/30 bg-emerald-500/10 p-3 text-center text-sm font-medium text-emerald-800 dark:text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-md border border-red-600/30 bg-red-500/10 p-3 text-center text-sm text-danger">
          {error}
        </div>
      )}

      {user.role === 'FRONTDESK' &&
        currentStatus === 'in' &&
        marketplaceConfigured &&
        ownsActiveDrawer && (
          <Marketplace
            items={catalogItems}
            cart={cartRows}
            due={cartTotalCents}
            busy={Boolean(marketplaceBusyId) || finalizingPayment}
            onAdjust={adjustCartQty}
            onClear={clearCart}
            onPay={openPayDialog}
            sales={{ total: marketplaceTotalCents, cash: marketplaceCashCents, card: marketplaceCardCents }}
            previous={lastShift}
          />
        )}

      {user.role === 'FRONTDESK' &&
        currentStatus === 'in' &&
        drawerHeldByOther &&
        !ownsActiveDrawer && (
          <div className="rounded-lg border border-border bg-slate-50/90 px-4 py-3 text-sm text-slate-600">
            Cash drawer is already activated by{' '}
            <span className="font-medium text-slate-800">{drawerHeldByOther}</span>. Marketplace
            sales are managed on their shift.
          </div>
        )}

      {user.role === 'FRONTDESK' && currentStatus === 'in' && !marketplaceConfigured && (
        <div className="rounded-lg border border-dashed border-border bg-slate-50/80 px-4 py-3 text-sm text-slate-500">
          {marketplace?.marketplace_enabled === false
            ? 'Marketplace is turned off. An admin can enable it in Settings → Marketplace.'
            : 'Marketplace buttons appear here after an admin adds items in Settings → Marketplace.'}
        </div>
      )}

      {/* Bottom row — Recent activity | Schedule */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex min-h-[260px] flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-none">
          <div className="border-b border-border-subtle px-4 py-3 sm:px-5">
            <h3 className="text-sm font-semibold text-foreground">Recent activity</h3>
          </div>
          <div className="flex-1">
            {loadingList ? (
              <div className="space-y-3 p-5 animate-pulse">
                <div className="h-4 w-full rounded bg-slate-100" />
                <div className="h-4 w-4/5 rounded bg-slate-100" />
                <div className="h-4 w-3/5 rounded bg-slate-100" />
              </div>
            ) : entries.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 py-10 text-center">
                <p className="text-sm text-foreground-muted">No punches yet</p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {entries.map((entry) => (
                  <li key={entry.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-800">{formatDate(entry)}</p>
                      <p className="mt-0.5 text-xs tabular-nums text-foreground-muted">
                        {formatTime(entry, 'clock_in_at')}
                        <span className="mx-1 text-slate-300">→</span>
                        {formatTime(entry, 'clock_out_at')}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      {entry.clock_out_at && entry.rounded_hours != null && (
                        <span className="text-sm font-medium tabular-nums text-slate-600">
                          {entry.rounded_hours.toFixed(1)}h
                        </span>
                      )}
                      {entry.clock_out_at == null && (
                        <span className="text-xs font-medium text-emerald-600">Active</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex min-h-[260px] flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-none">
          <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-5">
            <h3 className="text-sm font-semibold text-foreground">Schedule</h3>
            <Link href="/my-schedule" className="text-xs font-medium text-accent hover:text-accent-hover hover:underline">
              View all
            </Link>
          </div>
          <div className="flex-1">
            {loadingSchedule ? (
              <div className="space-y-3 p-5 animate-pulse">
                <div className="h-4 w-full rounded bg-slate-100" />
                <div className="h-4 w-4/5 rounded bg-slate-100" />
                <div className="h-4 w-3/5 rounded bg-slate-100" />
              </div>
            ) : shifts.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 py-10 text-center">
                <p className="text-sm text-foreground-muted">No shifts in the next 7 days</p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {shifts.map((shift) => {
                  const isToday = shift.shift_date === todayDateStr
                  let dayLabel = shift.shift_date
                  try {
                    dayLabel = isToday
                      ? `Today · ${format(parseISO(shift.shift_date), 'EEE, MMM d')}`
                      : format(parseISO(shift.shift_date), 'EEE, MMM d')
                  } catch {
                    /* keep raw */
                  }
                  const hoursLabel = formatShiftHours(shift.start_time, shift.end_time)
                  return (
                    <li
                      key={shift.id}
                      className={
                        isToday
                          ? 'flex items-center justify-between gap-3 border-l-[3px] border-l-accent bg-accent/10 px-4 py-3 sm:px-5'
                          : 'flex items-center justify-between gap-3 px-4 py-3 sm:px-5'
                      }
                    >
                      <div className="min-w-0">
                        <p
                          className={
                            isToday
                              ? 'truncate text-sm font-semibold text-foreground'
                              : 'truncate text-sm font-medium text-slate-800'
                          }
                        >
                          {dayLabel}
                        </p>
                        <p
                          className={
                            isToday
                              ? 'mt-0.5 text-xs tabular-nums text-foreground-muted'
                              : 'mt-0.5 text-xs tabular-nums text-foreground-muted'
                          }
                        >
                          {formatShiftTime(shift.start_time)}
                          <span className="mx-1 text-slate-300">→</span>
                          {formatShiftTime(shift.end_time)}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        {hoursLabel && (
                          <p
                            className={
                              isToday
                                ? 'text-sm font-medium tabular-nums text-accent'
                                : 'text-sm font-medium tabular-nums text-slate-600'
                            }
                          >
                            {hoursLabel}
                          </p>
                        )}
                        <p
                          className={
                            isToday
                              ? 'mt-0.5 text-xs font-medium uppercase tracking-wide text-accent'
                              : 'mt-0.5 text-xs capitalize text-foreground-muted'
                          }
                        >
                          {isToday ? 'Today' : shift.status}
                        </p>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      </div>

      <ConfirmationDialog
        isOpen={showPunchConfirm}
        title={currentStatus === 'in' ? 'Clock out?' : 'Clock in?'}
        message={
          drawerActiveNote && currentStatus === 'out'
            ? `Cash drawer already activated by ${drawerActiveNote}.`
            : punchConfirmAfterCash
              ? currentStatus === 'in'
                ? 'Submit with the cash amounts you entered?'
                : 'Submit with the starting cash you entered?'
              : currentStatus === 'in'
                ? 'End your shift now.'
                : 'Start your shift now.'
        }
        confirmText={currentStatus === 'in' ? 'Clock out' : 'Clock in'}
        cancelText="Cancel"
        onConfirm={confirmPunchIntent}
        onCancel={cancelPunchConfirm}
      />

      {showPayDialog && (
        <PaymentDialog
          due={cartTotalCents}
          cash={payCashAmount}
          card={payCardAmount}
          onCash={onPayCashChange}
          onCard={onPayCardChange}
          allCash={setPayAllCash}
          allCard={setPayAllCard}
          error={payError}
          pending={finalizingPayment}
          cancel={() => setShowPayDialog(false)}
          confirm={confirmPay}
        />
      )}

      {showCashDialog &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[9999] flex h-full w-full items-center justify-center overflow-y-auto bg-black/40 p-4">
            <div className="relative m-4 w-full max-w-md rounded-lg border border-border bg-surface shadow-none">
              <div className="border-b border-border-subtle px-5 py-4 sm:px-6">
                <h3 className="text-lg font-semibold text-slate-900">
                  {currentStatus === 'in' ? 'Ending cash count' : 'Starting cash count'}
                </h3>
                <p className="mt-1 text-sm text-slate-500">
                  {currentStatus === 'in'
                    ? 'Enter cash amounts for your shift.'
                    : 'Enter the starting cash in the drawer.'}
                </p>
              </div>

              <div className="space-y-4 px-5 py-5 sm:px-6">
                {currentStatus === 'out' ? (
                  <div className="space-y-4">
                    {expectedStartCashCents != null && (
                      <div className="rounded-lg border border-border bg-slate-50 px-3 py-3">
                        <p className="text-xs font-medium text-slate-500">Previous shift ending balance</p>
                        <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">
                          {formatCurrencyCents(expectedStartCashCents)}
                        </p>
                      </div>
                    )}
                    <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem] sm:gap-4">
                      <CashInfoLabel
                        label="Starting cash"
                        hint="Cash amount in the drawer when you clock in"
                        required
                      />
                      <div className="relative">
                        <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-sm text-foreground-muted">
                          $
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={cashAmount}
                          onChange={(e) => {
                            setCashAmount(e.target.value)
                            setCashError(null)
                          }}
                          onKeyDown={(e) => e.key === 'Enter' && handleCashDialogSubmit()}
                          autoFocus
                          className={`block w-full rounded-lg border py-2.5 pl-7 pr-3 text-sm font-semibold tabular-nums text-slate-900 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent ${
                            cashError || startCashMismatch ? 'border-amber-400' : 'border-slate-200'
                          }`}
                          placeholder="0.00"
                          disabled={loading}
                        />
                      </div>
                    </div>
                    {startCashMismatch && (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm text-amber-800">
                        Amount does not match previous balance. If you continue, a warning will be sent to the manager.
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    {(
                      [
                        {
                          label: 'Current cash in drawer',
                          value: currentCashAmount,
                          set: setCurrentCashAmount,
                          hint: 'Count of cash currently in the drawer',
                          readOnly: false,
                          max: undefined as number | undefined,
                        },
                        {
                          label: 'Drop amount',
                          value: dropAmount,
                          set: (v: string) => {
                            const current = parseFloat(currentCashAmount)
                            const next = parseFloat(v)
                            if (
                              Number.isFinite(current) &&
                              current >= 0 &&
                              Number.isFinite(next) &&
                              next > current
                            ) {
                              setDropAmount(current.toFixed(2))
                              setCashError('Drop amount cannot exceed current cash in drawer')
                              return
                            }
                            setDropAmount(v)
                            setCashError(null)
                          },
                          hint: 'Prefills as current − starting; cannot exceed current cash',
                          readOnly: false,
                          max: (() => {
                            const n = parseFloat(currentCashAmount)
                            return Number.isFinite(n) && n >= 0 ? n : undefined
                          })(),
                        },
                        {
                          label: 'Cash in drawer after drop',
                          value: cashAmount,
                          set: setCashAmount,
                          hint: 'Auto: current cash − drop',
                          readOnly: true,
                          max: undefined as number | undefined,
                        },
                      ] as Array<{
                        label: string
                        value: string
                        set: (v: string) => void
                        hint: string
                        readOnly: boolean
                        max?: number
                      }>
                    ).map((field) => (
                      <div
                        key={field.label}
                        className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem] sm:gap-4"
                      >
                        <CashInfoLabel label={field.label} hint={field.hint} required={!field.readOnly} />
                        <div className="relative">
                          <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-sm text-foreground-muted">
                            $
                          </span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max={field.max}
                            value={field.value}
                            readOnly={field.readOnly}
                            onChange={(e) => {
                              if (field.readOnly) return
                              field.set(e.target.value)
                              if (field.label !== 'Drop amount') setCashError(null)
                            }}
                            className={`block w-full rounded-lg border py-2.5 pl-7 pr-3 text-sm tabular-nums text-slate-900 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent ${
                              field.readOnly
                                ? 'cursor-default border-border bg-slate-50 text-slate-700'
                                : cashError
                                  ? 'border-red-300'
                                  : 'border-slate-200'
                            }`}
                            placeholder="0.00"
                            disabled={loading}
                          />
                        </div>
                      </div>
                    ))}

                    {marketplaceConfigured && (
                      <div className="space-y-2 rounded-lg border border-border bg-slate-50/80 px-3 py-3">
                        <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem] sm:gap-4">
                          <CashInfoLabel
                            label="Marketplace sales"
                            hint="Finalized Cash/Card sales from the dashboard (read-only)"
                          />
                          <p className="text-right text-sm font-semibold tabular-nums text-slate-900 sm:pr-1">
                            {formatCurrencyCents(marketplaceTotalCents)}
                          </p>
                        </div>
                        <div className="flex justify-between gap-3 border-t border-border pt-2 text-xs text-slate-500">
                          <span>
                            Cash{' '}
                            <span className="font-medium tabular-nums text-emerald-700">
                              {formatCurrencyCents(marketplaceCashCents)}
                            </span>
                          </span>
                          <span>
                            Card{' '}
                            <span className="font-medium tabular-nums text-sky-700">
                              {formatCurrencyCents(marketplaceCardCents)}
                            </span>
                          </span>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {cashError && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-center text-sm text-red-600">
                    {cashError}
                  </p>
                )}
              </div>

              <div className="space-y-2 border-t border-slate-100 px-5 py-4 sm:px-6">
                <button
                  type="button"
                  onClick={handleCashDialogSubmit}
                  disabled={
                    loading ||
                    (currentStatus === 'out' &&
                      (!cashAmount || parseFloat(cashAmount) < 0)) ||
                    (currentStatus === 'in' &&
                      (!currentCashAmount ||
                        parseFloat(currentCashAmount) < 0 ||
                        !dropAmount ||
                        parseFloat(dropAmount) < 0 ||
                        parseFloat(dropAmount) > parseFloat(currentCashAmount) ||
                        autoEndCashCents == null))
                  }
                  className="flex w-full items-center justify-center rounded-lg bg-accent py-3 text-sm font-medium text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loading ? 'Processing…' : 'Continue'}
                </button>
                <button
                  type="button"
                  onClick={handleCashDialogCancel}
                  disabled={loading}
                  className="w-full py-2.5 text-sm text-slate-500 hover:text-slate-700 disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
