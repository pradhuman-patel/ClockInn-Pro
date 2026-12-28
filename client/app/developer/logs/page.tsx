'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import { DeveloperAuthLoading, useDeveloperAuth } from '@/components/developer/useDeveloperAuth'
import { LogsConsole } from '@/components/logs/LogsConsole'

export default function DeveloperLogsPage() {
  const { loading } = useDeveloperAuth()
  const [stats, setStats] = useState<Record<string, number> | null>(null)
  useEffect(() => {
    if (loading) return
    const controller = new AbortController()
    const refresh = () => api.get('/developer/security-summary', { signal: controller.signal })
      .then(res => setStats(res.data)).catch(() => setStats(null))
    void refresh()
    const timer = setInterval(refresh, 60000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [loading])
  if (loading) return <DeveloperAuthLoading />
  return <div className="space-y-6">
    <h1 className="text-2xl font-semibold">Activity logs</h1>
    <section aria-label="Session security" className="grid grid-cols-2 gap-4 border-y border-border py-5 text-sm text-foreground-muted lg:grid-cols-4">
      {stats ? Object.entries(stats).map(([label, value]) => (
        <div key={label}>{label}<strong className="mt-1 block text-2xl font-semibold text-foreground">{value}</strong></div>
      )) : 'Session summary unavailable'}
    </section>
    <LogsConsole />
  </div>
}
