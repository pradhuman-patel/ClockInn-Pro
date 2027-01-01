import type { ReviewVacation } from './DraftHoursDialog'

export type ReviewEmployee = {
  employee_id: string
  employee_name: string
  vacation_usage?: Record<string, number> | null
  payment_method?: string | null
  pay_method: 'HOURLY' | 'PER_ROOM' | 'SALARIED'
  pay_rate_cents: number
  overtime_multiplier: number
  rooms_cleaned?: number | null
  estimated_pay_cents: number
  regular_minutes: number
  overtime_minutes: number
  open_entry_count: number
  entries: {
    id: string
    clock_in_local: string | null
    clock_out_local: string | null
    break_minutes: number
    hours: number
    is_open: boolean
  }[]
}

export type ReviewInputs = {
  salary?: string
  rooms?: string
  regular?: string
  overtime?: string
  vacation?: string
  vacationRate?: number | null
}

export type ReviewHours = {
  pay_method: ReviewEmployee['pay_method']
  regular_minutes: number
  overtime_minutes: number
  source_regular_minutes: number
  source_overtime_minutes: number
}

export const formatHours = (minutes: number) => (minutes / 60).toFixed(2)

const payGroups = [
  { method: 'HOURLY', label: 'Hourly' },
  { method: 'SALARIED', label: 'Salaried' },
  { method: 'PER_ROOM', label: 'Per room' },
] as const

const nameOrder = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

export function groupReviewRows(rows: ReturnType<typeof reviewTotals>['rows']) {
  return payGroups.map(group => ({
    ...group,
    rows: rows.filter(({ emp }) => emp.pay_method === group.method)
      .sort((a, b) => nameOrder.compare(a.emp.employee_name, b.emp.employee_name)),
  })).filter(group => group.rows.length)
}

export type SalaryOverride = { previous_cents: number; gross_cents: number }

export function parseGrossCents(value: string) {
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null
  const cents = Math.round(Number(value) * 100)
  return cents <= 2147483647 ? cents : null
}

export function parseHours(value: string | undefined, fallback: number, maxHours: number) {
  if (value === undefined) return fallback
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value) || Number(value) > maxHours) return null
  return Math.round(Number(value) * 60)
}

export function reviewTotals(
  employees: ReviewEmployee[],
  inputs: Record<string, ReviewInputs>,
  maxHours: number,
) {
  const reviewHours: Record<string, ReviewHours> = {}
  const salaries: Record<string, SalaryOverride> = {}
  const roomCounts: Record<string, number> = {}
  const roomRates: Record<string, number> = {}
  const vacations: Record<string, ReviewVacation> = {}
  let totalMinutes = 0
  let totalCents = 0
  let openPunches = 0
  const rows = employees.map(emp => {
    const id = emp.employee_id
    const draft = inputs[id] ?? {}
    const hourly = emp.pay_method === 'HOURLY'
    const regular = parseHours(draft.regular, emp.regular_minutes, maxHours)
    const overtime = parseHours(draft.overtime, emp.overtime_minutes, maxHours)
    const leave = parseHours(draft.vacation, 0, maxHours)
    const regularMinutes = regular ?? emp.regular_minutes
    const overtimeMinutes = overtime ?? emp.overtime_minutes
    const leaveMinutes = leave ?? 0
    const leaveRate = emp.pay_method === 'PER_ROOM' ? draft.vacationRate : emp.pay_rate_cents
    const needsRate = leaveMinutes > 0 && emp.pay_method !== 'SALARIED' && !leaveRate
    const perRoom = emp.pay_method === 'PER_ROOM'
    const sourceRooms = emp.rooms_cleaned ?? 0
    const rawRooms = perRoom ? draft.rooms ?? String(sourceRooms) : '0'
    const invalidRooms = !/^\d+$/.test(rawRooms) || Number(rawRooms) > 9999
    const roomCount = invalidRooms ? sourceRooms : Number(rawRooms)
    if (perRoom) {
      roomCounts[id] = roomCount
      roomRates[id] = emp.pay_rate_cents
    }
    const gross = emp.pay_method === 'SALARIED' && draft.salary !== undefined
      ? parseGrossCents(draft.salary) : emp.estimated_pay_cents
    if (emp.pay_method === 'SALARIED' && gross !== null && gross !== emp.estimated_pay_cents) {
      salaries[id] = { previous_cents: emp.estimated_pay_cents, gross_cents: gross }
    }
    const error = gross === null ? 'Enter a valid gross amount with up to two decimal places.'
      : invalidRooms ? 'Enter a whole number of rooms from 0 to 9,999.'
      : regular === null || overtime === null || leave === null
      ? `Enter 0–${maxHours} hours with up to two decimal places.`
      : regularMinutes + overtimeMinutes > maxHours * 60
        ? `Regular and OT hours cannot exceed ${maxHours} for this period.`
        : needsRate ? 'Vacation rate required.' : null
    let earnings = perRoom ? roomCount * emp.pay_rate_cents : gross ?? emp.estimated_pay_cents
    const manual = regularMinutes !== emp.regular_minutes || overtimeMinutes !== emp.overtime_minutes
    if (manual) {
      reviewHours[id] = {
        pay_method: emp.pay_method,
        regular_minutes: regularMinutes, overtime_minutes: overtimeMinutes,
        source_regular_minutes: emp.regular_minutes, source_overtime_minutes: emp.overtime_minutes,
      }
    }
    // Hours on salary and per-room lines are for tracking only.
    if (manual && hourly) {
      // Match payroll's separate rounding of regular and overtime pay to cents.
      const multiplier = Math.round(emp.overtime_multiplier * 100)
      earnings = Math.round(regularMinutes * emp.pay_rate_cents / 60)
        + Math.round(overtimeMinutes * emp.pay_rate_cents * multiplier / 6000)
    }
    if (leaveMinutes) {
      vacations[id] = {
        total_minutes: leaveMinutes,
        hourly_rate_cents: emp.pay_method === 'PER_ROOM' ? leaveRate ?? null : null,
      }
    }
    const leaveCents = emp.pay_method === 'SALARIED' ? 0 : Math.round(leaveMinutes * (leaveRate ?? 0) / 60)
    const minutes = regularMinutes + overtimeMinutes + leaveMinutes
    const cents = earnings + leaveCents
    totalMinutes += minutes
    totalCents += cents
    openPunches += emp.open_entry_count
    return { emp, minutes, cents, leaveMinutes, roomCount, invalidRooms, manual, error, needsRate }
  })
  return { rows, totalMinutes, totalCents, openPunches, reviewHours, salaries, vacations, roomCounts, roomRates }
}
