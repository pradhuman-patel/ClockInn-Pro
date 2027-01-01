// Run with node --test tests/session.cjs. Simulated responses only.
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const axios = require('axios')
const fs = require('node:fs')
const path = require('node:path')
require.extensions['.ts'] = (module, filename) => {
  module._compile(ts.transpile(fs.readFileSync(filename, 'utf8'), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  }), filename)
}
global.window = { location: { pathname: '/dashboard', href: '/dashboard' } }
const auth = require(path.resolve(__dirname, '../lib/api.ts'))
const token = suffix => 'test.' + Buffer.from(JSON.stringify({ exp: Date.now()/1000 + 3600 })).toString('base64url') + '.' + suffix
const failure = (status, config) => new axios.AxiosError('mock', undefined, config, null, status ? { status } : undefined)
test.afterEach(() => {
  auth.stopTokenRefreshInterval()
  auth.clearTokens()
  window.location.href = '/dashboard'
})
test('parallel startup uses a single rotation', async () => {
  let calls = 0
  axios.post = async () => { calls++; return { data: { access_token: token('new') } } }
  assert.deepEqual(await Promise.all([auth.initializeAuth(), auth.initializeAuth()]), [true,true])
  assert.equal(calls, 1)
})
for (const status of [undefined, 429, 503, 401]) {
  test('refresh failure ' + (status || 'offline'), async () => {
    axios.post = async () => { throw failure(status) }
    if (status === 401) assert.equal(await auth.initializeAuth(), false)
    else await assert.rejects(auth.initializeAuth())
    const tokenValue = token('old')
    auth.setTokens(tokenValue)
    auth.default.defaults.adapter = async config => { throw failure(401,config) }
    await assert.rejects(auth.default.get('/users/me'))
    assert.equal(auth.getAccessToken(), status === 401 ? null : tokenValue)
    assert.equal(window.location.href, status === 401 ? '/login?expired=true' : '/dashboard')
  })
}
test('forbidden page does not end the session', async () => {
  const access = token('old')
  auth.setTokens(access)
  auth.default.defaults.adapter = async config => { throw failure(403,config) }
  await assert.rejects(auth.default.get('/users/me'))
  assert.equal(auth.getAccessToken(), access)
})

test('the authenticated client only attaches a token to ClockInn API paths', async () => {
  const access = token('local')
  auth.setTokens(access)
  const requests = []
  const adapter = async config => {
    requests.push(config)
    return { status: 200, data: {}, config }
  }
  for (const url of ['https://other.invalid/path', '//other.invalid/path', '/\\other.invalid/path']) {
    await assert.rejects(auth.default.get(url, { adapter }), /ClockInn API path/)
  }
  await auth.default.get('/users/me', { baseURL: 'https://other.invalid', adapter })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].baseURL, auth.default.defaults.baseURL)
  assert.equal(requests[0].headers.Authorization, 'Bearer ' + access)
})
