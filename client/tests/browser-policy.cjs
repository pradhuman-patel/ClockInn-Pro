const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { NextRequest } = require('next/server')

process.env.NODE_ENV = 'production'
process.env.NEXT_PUBLIC_API_URL = 'https://api.example.org'
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpile(fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  }), filename)
}
const { middleware } = require('../middleware.ts')

test('each document receives a fresh script nonce and cannot be shared from cache', () => {
  const seen = new Set()
  for (const path of ['/login', '/login', '/payroll', '/kiosk/example']) {
    const request = new NextRequest('https://app.example.org' + path)
    const { headers } = middleware(request)
    const policy = headers.get('content-security-policy')
    const nonce = headers.get('x-middleware-request-x-nonce')
    assert.ok(nonce && !seen.has(nonce))
    seen.add(nonce)
    assert.equal(headers.get('x-middleware-request-content-security-policy'), policy)
    assert.ok(policy.includes("script-src 'self' 'nonce-" + nonce + "' 'strict-dynamic'"))
    assert.match(policy, /connect-src 'self' https:\/\/api\.example\.org;/)
    assert.match(policy, /frame-ancestors 'none'/)
    assert.match(headers.get('cache-control'), /no-store/)
  }
})
