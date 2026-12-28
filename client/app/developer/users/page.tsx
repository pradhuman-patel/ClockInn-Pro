'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import logger from '@/lib/logger'
import { DeveloperAuthLoading, useDeveloperAuth } from '@/components/developer/useDeveloperAuth'
import { PortalUserTable } from '@/components/developer/PortalUserTable'
import { ListRowsSkeleton } from '@/components/ui/Skeleton'
import { Input, Select } from '@/components/ui/Input'

export default function DeveloperTenantUsersPage() {
  const { user, loading: authLoading } = useDeveloperAuth()
  const [rows, setRows] = useState<Parameters<typeof PortalUserTable>[0]['rows']>([])
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (authLoading || !user) return
    let cancelled = false
    const load = async () => {
      setLoading(true)
      try {
        const params: Record<string, string | boolean> = { exclude_developers: true }
        if (search.trim()) params.q = search.trim()
        if (roleFilter) params.role = roleFilter
        const res = await api.get('/developer/users', { params })
        if (!cancelled) setRows(Array.isArray(res.data) ? res.data : [])
      } catch (e) {
        if (!cancelled) {
          setRows([])
          logger.error('Failed to load users', e as Error)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    const t = setTimeout(load, search ? 250 : 0)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [authLoading, user, search, roleFilter])

  if (authLoading) return <DeveloperAuthLoading />

  return (
    <div className="mx-auto max-w-6xl">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold">Users</h1>
          <p className="mt-1 text-sm text-foreground-muted">
            Company admins, managers and staff.
          </p>
        </header>
        <section>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row">
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search by name or email"
              placeholder="Search by name or email"
              className="flex-1"
            />
            <Select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="sm:w-48"
            >
              <option value="">All roles</option>
              <option value="ADMIN">ADMIN</option>
              <option value="MANAGER">MANAGER</option>
              <option value="FRONTDESK">FRONTDESK</option>
              <option value="HOUSEKEEPING">HOUSEKEEPING</option>
              <option value="MAINTENANCE">MAINTENANCE</option>
              <option value="RESTAURANT">RESTAURANT</option>
              <option value="SECURITY">SECURITY</option>
            </Select>
          </div>
          {loading ? (
            <ListRowsSkeleton label="Loading users" />
          ) : (
            <PortalUserTable
              clearFilters={(search || roleFilter) ? () => { setSearch(''); setRoleFilter('') } : undefined}
              rows={rows}
              showCompany
              emptyLabel="No users found."
              countLabel="user"
            />
          )}
        </section>
    </div>
  )
}
