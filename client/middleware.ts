import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const api = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').origin

// The API enforces authorization. This policy protects the browser document.
// Next.js reads the request CSP to nonce its own scripts during dynamic rendering.
export function middleware(request: NextRequest) {
  if (process.env.NODE_ENV !== 'production') return NextResponse.next()

  const nonce = btoa(crypto.randomUUID())
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${api}`,
    "img-src 'self' data: blob: https:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:", // PDF preview
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'self'",
  ].join('; ')

  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', policy)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', policy)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

export const config = {
  matcher: ['/((?!api/|session-api/|_next/static/|_next/image|favicon\\.ico|favicon\\.svg|icon$).*)'],
}
