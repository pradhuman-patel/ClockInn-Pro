'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import logger from '@/lib/logger'
import { DeveloperAuthLoading, useDeveloperAuth } from '@/components/developer/useDeveloperAuth'
import StorageUsage, { type StorageTotals } from '@/components/developer/StorageUsage'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/Card'

interface SystemStats {
  total_users: number
  active_users: number
  admin_users: number
  employee_users: number
  developer_users: number
  verified_users: number
  total_companies: number
  active_sessions: number
  total_time_entries: number
  today_time_entries: number
  database_status: string
  database_error?: string
  configuration: Record<string, unknown>
}

interface SystemInfo {
  python_version: string
  platform: string
  system: string
  processor: string
  server_time: string
}

interface HealthStatus {
  status: string
  service: {
    version: string
    uptime: { formatted: string }
  }
  database: { status?: string; version?: { major: number; minor: number } }
}

function formatTimestamp(timestamp: string) {
  if (!timestamp) return 'N/A'
  try {
    return new Date(timestamp).toLocaleString()
  } catch {
    return timestamp
  }
}

export default function DeveloperOverviewPage() {
  const { user, loading: authLoading } = useDeveloperAuth()
  const [stats, setStats] = useState<SystemStats | null>(null)
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null)
  const [health, setHealth] = useState<HealthStatus | null>(null)
  const [refreshing, setRefreshing] = useState(true)
  const [storage, setStorage] = useState<StorageTotals | null>(null)

  const load = async () => {
    setRefreshing(true)
    try {
      const [statsRes, systemRes, healthRes, storageRes] = await Promise.all([
        api.get('/developer/stats').catch(() => null),
        api.get('/developer/system-info').catch(() => null),
        api.get('/health').catch(() => null),
        api.get<StorageTotals>('/developer/storage', { timeout: 6000 }).catch(() => null),
      ])
      setStorage(storageRes?.data ?? null)
      if (statsRes) setStats(statsRes.data)
      if (systemRes) setSystemInfo(systemRes.data)
      if (healthRes) setHealth(healthRes.data)
    } catch (e) {
      logger.error('Failed to fetch system data', e as Error)
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (authLoading || !user) return
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user])

  if (authLoading) return <DeveloperAuthLoading />

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Overview</h1>
        </div>
        <Button variant="secondary" loading={refreshing} onClick={load}>
          Refresh
        </Button>
      </div>

      <StorageUsage totals={storage} loading={refreshing} />
      <CompanyChecks />
      {health && (
        <div className="grid gap-6 sm:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Service</CardTitle>
            </CardHeader>
            <CardBody className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-foreground-muted">Status</span>
                <Badge variant={health.status === 'healthy' ? 'success' : 'danger'} dot>
                  {health.status.toUpperCase()}
                </Badge>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-foreground-muted">Uptime</span>
                <span className="font-medium">{health.service?.uptime?.formatted || 'N/A'}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-foreground-muted">Version</span>
                <span className="font-medium">{health.service?.version || 'N/A'}</span>
              </div>
            </CardBody>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Database</CardTitle>
            </CardHeader>
            <CardBody className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-foreground-muted">Connection</span>
                <Badge variant={health.database?.status === 'connected' ? 'success' : 'danger'} dot>
                  {(health.database?.status || 'unknown').toUpperCase()}
                </Badge>
              </div>
              {health.database?.version && (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-foreground-muted">Version</span>
                  <span className="font-medium">
                    {health.database.version.major}.{health.database.version.minor}
                  </span>
                </div>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      {stats && (
        <>
          <dl className="grid grid-cols-2 gap-6 border-y border-border py-6 lg:grid-cols-4">
            {[
              { label: 'Total users', value: stats.total_users, sub: `${stats.active_users} active` },
              { label: 'Companies', value: stats.total_companies, sub: '' },
              { label: 'Time entries', value: stats.total_time_entries, sub: `${stats.today_time_entries} today` },
              { label: 'Active sessions', value: stats.active_sessions, sub: '' },
            ].map((item) => (
              <div key={item.label}>
                <dt className="text-sm text-foreground-muted">{item.label}</dt>
                <dd className="mt-1 text-3xl font-semibold tracking-tight">{item.value}</dd>
                {item.sub && <dd className="mt-1 text-xs text-foreground-muted">{item.sub}</dd>}
              </div>
            ))}
          </dl>

          <Card>
            <CardHeader>
              <CardTitle>User breakdown</CardTitle>
            </CardHeader>
            <CardBody>
              <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                {[
                  ['Admins', stats.admin_users],
                  ['Employees', stats.employee_users],
                  ['Developers', stats.developer_users],
                  ['Verified', stats.verified_users],
                ].map(([label, value]) => (
                  <div key={label as string}>
                    <p className="text-sm text-foreground-muted">{label}</p>
                    <p className="text-2xl font-semibold text-foreground">{value}</p>
                  </div>
                ))}
              </div>
            </CardBody>
          </Card>
        </>
      )}

      {systemInfo && health && (
        <Card>
          <CardHeader>
            <CardTitle>System information</CardTitle>
          </CardHeader>
          <CardBody>
            <dl className="grid gap-4 md:grid-cols-2">
              {[
                ['Platform', systemInfo.platform || 'N/A'],
                ['System', systemInfo.system || 'N/A'],
                ['Processor', systemInfo.processor || 'N/A'],
                ['Python', systemInfo.python_version || 'N/A'],
                ['Server time', formatTimestamp(systemInfo.server_time)],
                ['Uptime', health.service?.uptime?.formatted || 'N/A'],
              ].map(([label, value]) => (
                <div key={label as string}>
                  <dt className="text-sm font-medium text-foreground-muted">{label}</dt>
                  <dd className="mt-1 break-words text-sm text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
          </CardBody>
        </Card>
      )}

      {stats && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Database information</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-foreground-muted">Connection status</span>
                <Badge variant={stats.database_status === 'connected' ? 'success' : 'danger'} dot>
                  {(stats.database_status || 'unknown').toUpperCase()}
                </Badge>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-foreground-muted">Configured</span>
                <Badge variant={stats.configuration?.database_configured ? 'success' : 'danger'}>
                  {stats.configuration?.database_configured ? 'Yes' : 'No'}
                </Badge>
              </div>
              {stats.database_error && (
                <p className="text-xs text-red-600 dark:text-red-400">Error: {stats.database_error}</p>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Configuration status</CardTitle>
            </CardHeader>
            <CardBody className="space-y-3">
              {Object.entries(stats.configuration || {}).map(([key, value]) => {
                if (
                  key === 'database_info' ||
                  key.startsWith('gmail_') ||
                  key === 'email_configured' ||
                  key === 'email_service'
                ) {
                  return null
                }
                return (
                  <div key={key} className="flex items-center justify-between text-sm">
                    <span className="capitalize text-foreground-muted">{key.replace(/_/g, ' ')}</span>
                    <Badge variant={value ? 'success' : 'danger'}>
                      {typeof value === 'boolean' ? (value ? 'Configured' : 'Not configured') : String(value)}
                    </Badge>
                  </div>
                )
              })}
            </CardBody>
          </Card>
        </>
      )}
    </div>
  )
}

const checks = {
  company_mfa: 'Authenticator MFA for company users',
  portal_office_punch_in: 'Portal punch-in · office network and location',
  geofence_enabled: 'All punches · office location',
  kiosk_network_restriction_enabled: 'Kiosk · office network',
}
type Check = keyof typeof checks
type Policy = { id: string; name: string } & Record<Check, boolean | null>

function CompanyChecks() {
  const [rows, setRows] = useState<Policy[]>([])
  const [scope, setScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function reloadChecks() {
    setRows((await api.get('/developer/company-checks')).data)
  }
  useEffect(() => { reloadChecks().catch(() => setMessage('Unable to load company checks.')) }, [])
  const selected = rows.filter(r => !scope || r.id === scope)
  async function update(key: Check, enabled: boolean) {
    const target = scope ? selected[0].name : 'all ' + rows.length + ' companies'
    if (!window.confirm((enabled ? 'Enable ' : 'Disable ') + checks[key] + ' for ' + target + '?')) return
    setBusy(true)
    try {
      await api.put('/developer/company-checks', { key, enabled, company_id: scope || null })
      setMessage('Saved.')
      await reloadChecks()
    } catch (err: any) {
      setMessage(err.response?.data?.detail || 'Unable to confirm changes. Refresh and check again.')
    } finally { setBusy(false) }
  }
  return <Card>
    <CardHeader><CardTitle>Company security</CardTitle></CardHeader>
    <CardBody className="space-y-4">
      <select aria-label="Company scope" className="max-w-full rounded-md border border-border bg-surface p-2" disabled={busy} value={scope} onChange={e => { setScope(e.target.value); setMessage('') }}>
        <option value="">All current companies</option>
        {rows.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
      <p className="text-sm">Developer MFA stays on. Turning off company MFA keeps authenticator enrollments.</p>
      {(Object.keys(checks) as Check[]).map(key => {
        const states = new Set(selected.map(r => r[key]))
        const state = states.size === 1 ? selected[0][key] : undefined
        return <div key={key} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <span>{checks[key]} · {!selected.length ? '—' : state === undefined ? 'Mixed' : state === null ? 'Default' : state ? 'On' : 'Off'}</span>
          <div className="flex gap-2">{[true,false].map(value => <Button key={String(value)} variant="secondary" disabled={busy || !selected.length || state === value} onClick={() => update(key,value)}>{value ? 'Enable' : 'Disable'}</Button>)}</div>
        </div>
      })}
      <p role="status">{message}</p>
    </CardBody>
  </Card>
}
