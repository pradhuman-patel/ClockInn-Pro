'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { initializeAuth } from '@/lib/api'
import { WorkspaceSkeleton } from '@/components/ui/Skeleton'

const publicPaths = ['/login', '/register', '/verify-email', '/forgot-password', '/set-password', '/kiosk', '/unauthorized']

export function showSessionRetry() {
  window.dispatchEvent(new Event('clockinn:session-retry'))
}

export function SessionBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const bypass = pathname === '/' || publicPaths.some(path => pathname === path || pathname.startsWith(path + '/'))
  const [state, setState] = useState<'checking' | 'ready' | 'failed'>('checking')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (bypass) {
      setState('checking')
      return
    }
    let active = true
    const fail = () => { if (active) setState('failed') }
    window.addEventListener('clockinn:session-retry', fail)
    // Restore the cookie once before page effects start issuing API calls.
    initializeAuth().then(valid => {
      if (!active) return
      if (valid) setState('ready')
      else window.location.replace('/login')
    }).catch(fail)
    return () => {
      active = false
      window.removeEventListener('clockinn:session-retry', fail)
    }
  }, [attempt, bypass])

  if (bypass || state === 'ready') return <>{children}</>
  if (state === 'checking') return <WorkspaceSkeleton full />
  return (
    <main className="mx-auto max-w-md space-y-4 px-6 py-16">
      <h1 className="text-2xl font-semibold">Unable to load your workspace</h1>
      <p role="alert" className="text-sm text-foreground-muted">Check your connection and try again in a moment.</p>
      <button className="min-h-11 rounded-md bg-accent px-4 font-medium text-white"
        onClick={() => { setState('checking'); setAttempt(value => value + 1) }}>
        Try again
      </button>
    </main>
  )
}
