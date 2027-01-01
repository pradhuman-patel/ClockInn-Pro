const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

require.extensions['.tsx'] = require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpile(fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  }), filename)
}

const List = require('../components/payroll/PayrollLineItems.tsx').default
const render = (items, draft = true, filtered = false) =>
  renderToStaticMarkup(createElement(List, {items, draft, filtered, grossCents: 258500}))

const line = (name, pay_method, gross, details = {}) => ({
  id: name, employee_name: name, regular_minutes: 2400, overtime_minutes: 60, pay_rate_cents: 1500,
  regular_pay_cents: gross, overtime_pay_cents: 0, total_pay_cents: gross, exceptions_count: 0,
  details_json: { pay_method, payment_method: 'Check', ...details },
})

const salary = line('Sam', 'SALARIED', 180000, { review_hours: {}, vacation_minutes: 480 })
const rooms = line('Pat', 'PER_ROOM', 18500, { rooms_cleaned: 12, vacation_minutes: 60, vacation_pay_cents: 500 })
const hourly = line('Charlie', 'HOURLY', 60000, { payment_method: 'Cash', week_blocks: [{regular_limit: 2400}] })

test('generated payroll groups by saved pay basis, keeps zero rows and counts only hourly hours', () => {
  const legacy = {...line('Alice', undefined, 0), regular_minutes: 0, overtime_minutes: 0, included_in_export: false}
  const html = render([rooms, hourly, salary, legacy])
  assert.match(html, /Hourly.*Alice.*Charlie.*Salaried.*Sam.*Per room.*Pat/)
  assert.match(html, /Excluded from exports/)
  assert.match(html, /Regular hrs · 40.00/)
  assert.match(html, /OT hrs · 1.00/)
  assert.match(html, /Rooms · 12/)
  assert.match(html, /\$2,585.00/)
  assert.match(html, /Edit hours for Charlie/)
  assert.match(html, /Apply overtime for Charlie/)
  assert.match(html, /Edit gross pay for Sam/)
  assert.match(html, /Payment method for Pat/)
})

test('salaried and room lines hide hours in drafts, finalized runs and filtered totals', () => {
  for (const draft of [true, false]) {
    const html = render([rooms, salary], draft, true)
    assert.doesNotMatch(html, /hours|\bhrs\b|\bOT\b|overtime|Hourly/i)
    assert.match(html, /Vacation included in salary/)
    assert.match(html, /Vacation pay · \$5.00/)
    assert.match(html, /Matching total.*\$1,985.00/)
    if (!draft) assert.doesNotMatch(html, /<select|<button/)
  }
})
