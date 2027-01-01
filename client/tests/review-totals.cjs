const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpile(fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  }), filename)
}
const { groupReviewRows, reviewTotals } = require('../components/payroll/reviewTotals.ts')
const employee = {
  employee_id: 'one', pay_method: 'HOURLY', regular_minutes: 2400,
  overtime_minutes: 300, pay_rate_cents: 2000, overtime_multiplier: 1.5, estimated_pay_cents: 95000,
  open_entry_count: 0,
}

test('review groups employees alphabetically by pay basis without losing edits or zero rows', () => {
  const employees = [
    { ...employee, employee_id: 'rooms', employee_name: 'Zoe', pay_method: 'PER_ROOM', rooms_cleaned: 0,
      regular_minutes: 0, overtime_minutes: 0, estimated_pay_cents: 0 },
    { ...employee, employee_id: 'b', employee_name: 'Bob' },
    { ...employee, employee_id: 'fixed', employee_name: 'Cal', pay_method: 'SALARIED' },
    { ...employee, employee_id: 'a', employee_name: 'amy' },
  ]
  const { rows, totalCents } = reviewTotals(employees, { b: { regular: '20' }, fixed: { salary: '1800' } }, 168)
  const groups = groupReviewRows(rows)
  assert.deepEqual(groups.map(g => [g.label, ...g.rows.map(r => r.emp.employee_id)]), [
    ['Hourly', 'a', 'b'], ['Salaried', 'fixed'], ['Per room', 'rooms'],
  ])
  assert.equal(groups[0].rows[1].cents, 55000)
  assert.equal(groups[1].rows[0].cents, 180000)
  assert.equal(groups[2].rows[0].cents, 0)
  assert.equal(groups.flatMap(g => g.rows).reduce((sum, row) => sum + row.cents, 0), totalCents)
  assert.deepEqual(rows.map(r => r.emp.employee_id), ['rooms', 'b', 'fixed', 'a'])
  assert.equal(groupReviewRows(rows.slice(0, 1)).length, 1)
  assert.deepEqual(groupReviewRows([]), [])
})

test('review adds vacation once, using paid minutes and payroll-priced overtime', () => {
  const result = reviewTotals([employee], {one: {vacation: '7.5'}}, 168)
  assert.equal(result.totalMinutes, 3150)
  assert.equal(result.totalCents, 110000)
  assert.equal(result.rows[0].leaveMinutes, 450)
  assert.equal(result.openPunches, 0)
})

test('salary includes vacation, rooms use their own vacation rate, open punches stay flagged', () => {
  const fixed = { ...employee, regular_minutes: 0, overtime_minutes: 0, pay_method: 'SALARIED', estimated_pay_cents: 180000 }
  const room = {...fixed, employee_id:'two', pay_method:'PER_ROOM', rooms_cleaned:1, pay_rate_cents:1000}
  const result = reviewTotals([fixed, room, {...employee, employee_id:'three', open_entry_count:1}], {
    one:{vacation:'8'}, two:{rooms:'3',vacation:'1.5',vacationRate:1500},
  }, 168)
  assert.deepEqual(result.rows.map(r=>r.cents), [180000,5250,95000])
  assert.equal(result.totalMinutes, 3270)
  assert.equal(result.totalCents, 280250)
  assert.equal(result.openPunches, 1)
  assert.equal(reviewTotals([room], {two:{rooms:'0'}}, 168).totalCents, 0)
})

test('manual regular, OT and vacation are independent and restore to calculated hours', () => {
  const calculate = values => reviewTotals([employee], {one: values}, 168)
  const changed = calculate({regular: '37.5', overtime: '2.25', vacation: '8'})
  assert.equal(changed.totalMinutes, 2865)
  assert.equal(changed.totalCents, 97750)
  assert.deepEqual(changed.reviewHours.one, {
    pay_method: 'HOURLY', regular_minutes: 2250, overtime_minutes: 135, source_regular_minutes: 2400, source_overtime_minutes: 300,
  })
  assert.deepEqual(changed.vacations.one, {total_minutes:480, hourly_rate_cents:null})
  assert.equal(calculate({overtime:'0'}).totalCents, 80000)
  assert.equal(calculate({regular:'0'}).totalCents, 15000)
  assert.deepEqual(calculate({regular:'40', overtime:'5', vacation:'0'}).reviewHours, {})
  assert.equal(calculate({vacation:'8'}).totalCents, 111000)
})

test('zeroes, invalid inputs, room vacation rates and fractional pay', () => {
  const calculate = (values, emp=employee) => reviewTotals([emp], {one: values}, 168)
  for (const value of ['', '-1', '3.145', 'NaN', '1e2', '169']) {
    assert.ok(calculate({regular:value}).rows[0].error)
  }
  assert.ok(calculate({regular:'167',overtime:'2'}).rows[0].error)
  assert.ok(calculate({vacation:'2'}, {...employee, pay_method:'PER_ROOM'}).rows[0].needsRate)
  assert.equal(calculate({regular:'0',overtime:'0'}).totalCents, 0)
  const cash = {...employee, payment_method:'Cash', pay_rate_cents:1100, regular_minutes:0, overtime_minutes:0}
  assert.equal(calculate({regular:'40',overtime:'10.15'}, cash).totalCents, 60748)
})

test('salary override applies only to gross, even with vacation and tracked hours', () => {
  const fixed = { ...employee, pay_method: 'SALARIED', estimated_pay_cents: 180000, pay_rate_cents: 180000,
    regular_minutes: 0, overtime_minutes: 0 }
  const hourly = { ...employee, employee_id: 'two' }
  const calculate = salary => reviewTotals([fixed, hourly], {
    one: {salary, vacation:'8', regular:'40', overtime:'2'}, two:{salary:'50'},
  }, 168)
  const result = calculate('1675.25')
  assert.deepEqual(result.salaries, {one:{previous_cents:180000, gross_cents:167525}})
  assert.equal(result.totalCents, 262525)
  assert.equal(result.rows[0].minutes, 3000)
  assert.equal(calculate('0').rows[0].cents, 0)
  assert.equal(calculate(undefined).totalCents, 275000)
  assert.deepEqual(calculate('1800.00').salaries, {})
  for (const input of ['', '-20', '1.555', '1e3', '21474836.48']) {
    assert.ok(calculate(input).rows[0].error)
  }
})
