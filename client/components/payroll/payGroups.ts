const payGroups = [
  { method: 'HOURLY', label: 'Hourly' },
  { method: 'SALARIED', label: 'Salaried' },
  { method: 'PER_ROOM', label: 'Per room' },
] as const

const nameOrder = new Intl.Collator('en', { sensitivity: 'base', numeric: true })

type PayGroup = (typeof payGroups)[number]['method']

// Legacy payroll lines without a recorded pay basis were hourly.
export function groupByPayBasis<T>(
  rows: T[],
  basis: (row: T) => string | undefined,
  name: (row: T) => string,
) {
  const buckets: Record<PayGroup, T[]> = { HOURLY: [], SALARIED: [], PER_ROOM: [] }
  for (const row of rows) {
    const method = basis(row)
    const key = method === 'SALARIED' || method === 'PER_ROOM' ? method : 'HOURLY'
    buckets[key].push(row)
  }
  return payGroups.map(group => ({
    ...group,
    rows: buckets[group.method].sort((a, b) => nameOrder.compare(name(a), name(b))),
  })).filter(group => group.rows.length)
}
