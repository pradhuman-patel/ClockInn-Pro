// Run with node --test tests/pay-summary.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

require.extensions['.tsx'] = (module, filename) => {
  module._compile(ts.transpile(fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  }), filename)
}
const { default: PaySummary, overviewPaySummary, runPaySummary } = require('../components/payroll/PaySummary.tsx')
const render = (summary, overview = false) => renderToStaticMarkup(createElement(PaySummary, { summary, overview }))
const line = (employee_id, payment_method, total_pay_cents) => ({
  employee_id, total_pay_cents, details_json: { payment_method },
})

test('one run shows only the four pay figures and counts vacation once', () => {
  const rows = [line(1, 'Cash', 97350), line(2, 'Cash', 99165), line(3, 'Check', 180000),
    line(4, 'Check', 120000), line(5, 'Check', 105000), line(6, 'Check', 108500)]
  rows[0].details_json.cash_payment = { amount_cents: 97350 }
  rows[3].details_json.vacation_pay_cents = 70000
  const html = render(runPaySummary(710015, rows))
  assert.deepEqual(html.match(/\$[\d,.]+/g), ['$7,100.15', '$1,183.36', '$1,965.15', '$5,135.00'])
  assert.doesNotMatch(html, /hours|overtime|earner|rooms|deposit|unassigned/i)
})

test('overview excludes void runs and weights average pay by employee entries', () => {
  const summary = overviewPaySummary([
    {status:'FINALIZED', total_gross_pay_cents:80000, employee_count:2, payment_totals_cents:{Check:80000}},
    {status:'DRAFT', total_gross_pay_cents:10000, employee_count:1, payment_totals_cents:{Cash:10000}},
    {status:'VOID', total_gross_pay_cents:20000, employee_count:2, payment_totals_cents:{Cash:20000}},
  ])
  assert.deepEqual(render(summary, true).match(/\$[\d,.]+/g), ['$450.00','$300.00','$100.00','$800.00','$900.00'])
})

test('nonzero direct deposits and unassigned gross stay visible after a method change', () => {
  const rows = [line(1, 'Cash', 10000), line(2, null, 5000)]
  rows[0].details_json.payment_method = 'Direct Deposit'
  const html = render(runPaySummary(15000, rows))
  assert.match(html, /Direct Deposit \$100.00/)
  assert.match(html, /Unassigned \$50.00/)
})

test('empty payroll has no average and inconsistent totals show a warning', () => {
  assert.doesNotMatch(render(overviewPaySummary([]), true), /NaN|Infinity|role="alert"/)
  assert.match(render(runPaySummary(20000, [line(1,'Check',10000)])), /role="alert"/)
})
