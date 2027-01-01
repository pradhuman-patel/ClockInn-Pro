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
const StorageUsage = require('../components/developer/StorageUsage.tsx').default
function render(props) {
  return renderToStaticMarkup(createElement(StorageUsage, { loading: false, totals: {
    database_bytes: 22981779, disk_included_gb: 8, disk_capacity_gb: null,
    file_bytes: 0, files_included_gb: 100, has_file_storage: true, ...props,
  } }))
}

test('project data and organization file allowance are separate', () => {
  const html = render({})
  for (const label of ['22.98 MB', '0.29%', '8 GB included disk', '0 B', '100 GB included across the organization']) {
    assert.ok(html.includes(label))
  }
})
test('unknown storage stays unknown and disk capacity overrides the plan comparison', () => {
  const html = render({ file_bytes: null, disk_capacity_gb: 12 })
  assert.match(html, /Unavailable/)
  assert.match(html, /12 GB allocated disk/)
  assert.doesNotMatch(html, /0 B|8 GB included disk/)
})
test('size can exceed the allowance without an overflowing bar', () => {
  const html = render({database_bytes: 10000000000, has_file_storage: false})
  assert.match(html, /125%/)
  assert.match(html, /width:100%/)
  assert.doesNotMatch(html, /Project files/)
})
test('shares use only company data and distinguish duplicate names', () => {
  const html = render({ companies: [
    { name: 'Hotel', slug: 'north', data_bytes: 3000000 },
    { name: 'Hotel', slug: 'south', data_bytes: 1000000 },
  ] })
  for (const label of ['north', 'south', '3 MB', '1 MB', '75.0%', '25.0%']) assert.ok(html.includes(label))
})
test('company storage distinguishes empty and unavailable results', () => {
  assert.match(render({ companies: [] }), /No companies yet/)
  assert.match(render({ companies: null }), /Company usage unavailable/)
})
