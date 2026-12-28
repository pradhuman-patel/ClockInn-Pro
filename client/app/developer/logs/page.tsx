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
  return <>
    <section aria-label="Session security" className="grid grid-cols-2 gap-3 bg-slate-900 p-4 text-sm text-slate-200 md:grid-cols-4">
      {stats ? Object.entries(stats).map(([label, value]) => (
        <div key={label}>{label}<strong className="block text-xl text-white">{value}</strong></div>
      )) : 'Session summary unavailable'}
    </section>
    <LogsConsole />
  </>
}
