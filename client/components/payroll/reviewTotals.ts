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
  regular?: string
  overtime?: string
  vacation?: string
  vacationRate?: number | null
}

export type ReviewHours = {
  regular_minutes: number
  overtime_minutes: number
  source_regular_minutes: number
  source_overtime_minutes: number
}

export const formatHours = (minutes: number) => (minutes / 60).toFixed(2)

export function parseHours(value: string | undefined, fallback: number, maxHours: number) {
  if (value === undefined) return fallback
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value) || Number(value) > maxHours) return null
  return Math.round(Number(value) * 60)
}

export function reviewTotals(
  employees: ReviewEmployee[],
  inputs: Record<string, ReviewInputs>,
  rooms: Record<string, number>,
  maxHours: number,
) {
  const reviewHours: Record<string, ReviewHours> = {}
  const vacations: Record<string, ReviewVacation> = {}
  let totalMinutes = 0
  let totalCents = 0
  let openPunches = 0
  const rows = employees.map(emp => {
    const id = emp.employee_id
    const draft = inputs[id] ?? {}
    const hourly = emp.pay_method === 'HOURLY'
    const regular = parseHours(hourly ? draft.regular : undefined, emp.regular_minutes, maxHours)
    const overtime = parseHours(hourly ? draft.overtime : undefined, emp.overtime_minutes, maxHours)
    const leave = parseHours(draft.vacation, 0, maxHours)
    const regularMinutes = regular ?? emp.regular_minutes
    const overtimeMinutes = overtime ?? emp.overtime_minutes
    const leaveMinutes = leave ?? 0
    const leaveRate = emp.pay_method === 'PER_ROOM' ? draft.vacationRate : emp.pay_rate_cents
    const needsRate = leaveMinutes > 0 && emp.pay_method !== 'SALARIED' && !leaveRate
    const error = regular === null || overtime === null || leave === null
      ? `Enter 0–${maxHours} hours with up to two decimal places.`
      : regularMinutes + overtimeMinutes > maxHours * 60
        ? `Regular and OT hours cannot exceed ${maxHours} for this period.`
        : needsRate ? 'Vacation rate required.' : null
    const roomCount = rooms[id] ?? emp.rooms_cleaned ?? 0
    let earnings = emp.pay_method === 'PER_ROOM' ? roomCount * emp.pay_rate_cents : emp.estimated_pay_cents
    const manual = hourly && (regularMinutes !== emp.regular_minutes || overtimeMinutes !== emp.overtime_minutes)
    if (manual) {
      reviewHours[id] = {
        regular_minutes: regularMinutes, overtime_minutes: overtimeMinutes,
        source_regular_minutes: emp.regular_minutes, source_overtime_minutes: emp.overtime_minutes,
      }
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
    return { emp, minutes, cents, leaveMinutes, roomCount, manual, error, needsRate }
  })
  return { rows, totalMinutes, totalCents, openPunches, reviewHours, vacations }
}
