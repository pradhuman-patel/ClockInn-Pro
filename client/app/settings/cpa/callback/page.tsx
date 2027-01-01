'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import api, { initializeAuth } from '@/lib/api'

export default function CpaCallback() {
  const started = useRef(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (started.current) return
    started.current = true
    async function finish() {
      const params = new URLSearchParams(window.location.search)
      window.history.replaceState(window.history.state, '', window.location.pathname)
      const state = params.get('state')
      const code = params.get('code')
      if (!state || state !== sessionStorage.getItem('cpa-gmail-state') || !code) {
        setError('Gmail connection was canceled or expired.')
        return
      }
      sessionStorage.removeItem('cpa-gmail-state')
      if (!(await initializeAuth())) {
        setError('Sign in again to connect Gmail.')
        return
      }
      await api.post('/admin/payroll/cpa-email/callback', { code, state })
      window.location.replace('/settings?tab=cpa')
    }
    finish().catch(() => setError('Could not connect Gmail. Try again and allow sending email.'))
  }, [])
  return (
    <main className="mx-auto max-w-lg space-y-4 px-6 py-16 text-foreground">
      <h1 className="text-xl font-semibold">{error || 'Connecting Gmail…'}</h1>
      {error && <Link className="block text-accent underline" href="/settings?tab=cpa">Back to CPA email</Link>}
    </main>
  )
}
