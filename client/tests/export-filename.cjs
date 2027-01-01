const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpile(fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  }), filename)
}
const { exportFilename } = require('../lib/deliverExportBlob.ts')

test('download preserves the server CPA filename including spaces and Unicode', () => {
  const name = '12_14_2026 - 12_27_2026 LAKE VIEW INN.xlsx'
  assert.equal(exportFilename('attachment; filename="' + name + '"'), name)
  const next = '12_28_2026 - 01_10_2027 CAFÉ NORTH.xlsx'
  assert.equal(exportFilename("attachment; filename*=UTF-8''" + encodeURIComponent(next)), next)
  assert.equal(exportFilename("attachment; filename*=UTF-8''%xx"), undefined)
  assert.equal(exportFilename(undefined), undefined)
})
