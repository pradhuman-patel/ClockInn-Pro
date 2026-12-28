'use client'

import Link from 'next/link'
import { Badge } from '@/components/ui/Badge'

export type PortalUserRow = {
  id: string
  company_id: string | null
  company_name: string
  name: string
  email: string
  role: string
  status: string
  email_verified: boolean
  verification_required: boolean
  created_at: string
  last_login_at: string | null
}

export function PortalUserTable({
  rows,
  showCompany,
  emptyLabel,
  countLabel,
  clearFilters,
}: {
  rows: PortalUserRow[]
  showCompany: boolean
  emptyLabel: string
  countLabel: string
  clearFilters?: () => void
}) {
  if (rows.length === 0) {
    return (
      <div className="space-y-3 border-y border-border py-10 text-center text-sm">
        <p>{emptyLabel}</p>
        {clearFilters && <button className="min-h-11 rounded-md border border-border bg-surface px-4 hover:bg-border-subtle" type="button" onClick={clearFilters}>Clear filters</button>}
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface">
      <ul className="divide-y divide-border lg:hidden">
        {rows.map(u => (
          <li key={u.id} className="space-y-2 p-4 text-sm [overflow-wrap:anywhere]">
            <Link className="block font-semibold hover:underline" href={`/developer/users/${u.id}`}>
              {u.name}
              <span className="mt-1 block font-normal text-foreground-muted">{u.email}</span>
            </Link>
            {showCompany && (u.company_id ? (
              <Link className="inline-block text-foreground-muted underline underline-offset-2" href={`/developer/companies/${u.company_id}`}>{u.company_name}</Link>
            ) : <span>{u.company_name || '—'}</span>)}
            <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
              <Badge variant="neutral">{u.role}</Badge>
              <span className="capitalize">{u.status}</span>
              <span>{u.email_verified ? 'Verified' : 'Unverified'}</span>
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto lg:block">
      <table className="w-full divide-y divide-border">
        <thead className="bg-border-subtle/50">
          <tr>
            <th className="px-3 py-3 text-left text-xs font-medium text-foreground-muted">Name</th>
            <th className="px-3 py-3 text-left text-xs font-medium text-foreground-muted">Email</th>
            <th className="px-3 py-3 text-left text-xs font-medium text-foreground-muted">Role</th>
            {showCompany && (
              <th className="px-3 py-3 text-left text-xs font-medium text-foreground-muted">Company</th>
            )}
            <th className="px-3 py-3 text-left text-xs font-medium text-foreground-muted">Status</th>
            <th className="px-3 py-3 text-left text-xs font-medium text-foreground-muted">Verified</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {rows.map((u) => (
            <tr key={u.id} className="hover:bg-border-subtle/40">
              <td className="px-3 py-3 [overflow-wrap:anywhere]">
                <Link href={`/developer/users/${u.id}`} className="font-medium text-foreground hover:underline">
                  {u.name}
                </Link>
              </td>
              <td className="px-3 py-3 [overflow-wrap:anywhere] text-sm text-foreground-muted">{u.email}</td>
              <td className="px-3 py-3 [overflow-wrap:anywhere] text-sm">
                <Badge variant={u.role === 'DEVELOPER' ? 'neutral' : 'info'}>{u.role}</Badge>
              </td>
              {showCompany && (
                <td className="px-3 py-3 [overflow-wrap:anywhere] text-sm text-foreground-muted">
                  {u.company_id ? (
                    <Link href={`/developer/companies/${u.company_id}`} className="text-accent hover:underline">
                      {u.company_name}
                    </Link>
                  ) : (
                    <span>{u.company_name || '—'}</span>
                  )}
                </td>
              )}
              <td className="px-3 py-3 [overflow-wrap:anywhere] text-sm capitalize text-foreground-muted">{u.status}</td>
              <td className="px-3 py-3 [overflow-wrap:anywhere] text-sm">
                {u.email_verified ? (
                  <span className="text-emerald-700 dark:text-emerald-400">Yes</span>
                ) : (
                  <span className="text-amber-800 dark:text-amber-400">No</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <p className="border-t border-border px-4 py-3 text-xs text-foreground-muted">
        {rows.length} {countLabel}{rows.length === 1 ? '' : 's'}
      </p>
    </div>
  )
}
