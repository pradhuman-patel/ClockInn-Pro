interface CompanyUsage {
  name: string
  slug: string
  data_bytes: number
}

export interface StorageTotals {
  database_bytes: number | null
  disk_capacity_gb: number | null
  disk_included_gb: number | null
  has_file_storage: boolean
  file_bytes: number | null
  files_included_gb: number | null
  companies?: CompanyUsage[] | null
}

function formatSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000
    unit++
  }
  return bytes.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ' + units[unit]
}

function CompanyBreakdown({ companies }: { companies: StorageTotals['companies'] }) {
  const total = companies?.reduce((sum, row) => sum + row.data_bytes, 0) ?? 0
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const row of companies ?? []) {
    if (names.has(row.name)) duplicates.add(row.name)
    names.add(row.name)
  }

  return (
    <div className="border-t border-border pt-4">
      <h3 className="text-sm font-semibold text-foreground">Database usage by company</h3>
      {companies?.length ? (
        <>
          <p className="mt-1 text-xs text-foreground-muted">
            Estimated share of company data. Excludes shared records, indexes and separate file storage.
          </p>
          <ul className="mt-2 max-h-80 divide-y divide-border overflow-y-auto">
            {companies.map(row => {
              const percent = total ? row.data_bytes / total * 100 : 0
              return (
                <li key={row.slug} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem]">
                  <span className="break-words font-medium text-foreground">
                    {row.name}
                    {duplicates.has(row.name) && <span className="block text-xs text-foreground-muted">{row.slug}</span>}
                  </span>
                  <span className="col-span-2 row-start-2 flex items-center gap-3 sm:col-span-1 sm:row-start-auto">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-sm bg-border" aria-hidden="true">
                      <span className="block h-full bg-accent" style={{ width: percent + '%', minWidth: percent ? 2 : 0 }} />
                    </span>
                    <span className="w-12 text-right text-xs text-foreground-muted">
                      {percent > 0 && percent < 0.1 ? '<0.1' : percent.toFixed(1)}%
                    </span>
                  </span>
                  <span className="text-right font-medium text-foreground">{formatSize(row.data_bytes)}</span>
                </li>
              )
            })}
          </ul>
        </>
      ) : (
        <p className="mt-2 text-sm text-foreground-muted">
          {companies ? 'No companies yet.' : 'Company usage unavailable. Refresh to try again.'}
        </p>
      )}
    </div>
  )
}

function UsageRow({ label, bytes, gb, basis }: {
  label: string
  bytes: number | null
  gb: number | null
  basis: string
}) {
  const percent = bytes != null && gb ? bytes / (gb * 1e9) * 100 : null
  const ratio = percent != null && percent > 0 && percent < 0.01
    ? '<0.01%' : percent?.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%'
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">{label}</span>
        {percent != null && <span className="text-foreground-muted">{ratio}</span>}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xl font-semibold tracking-tight text-foreground">
          {bytes == null ? 'Unavailable' : formatSize(bytes)}
        </span>
        {gb != null && <span className="text-sm text-foreground-muted">{gb} GB {basis}</span>}
      </div>
      {percent != null && (
        <div className="h-1.5 overflow-hidden rounded-sm bg-border" aria-hidden="true">
          <div className="h-full bg-accent" style={{ width: Math.min(percent, 100) + '%', minWidth: percent > 0 ? 2 : 0 }} />
        </div>
      )}
    </div>
  )
}

export default function StorageUsage({ totals, loading }: { totals: StorageTotals | null; loading: boolean }) {
  return (
    <section aria-labelledby="storage-title" aria-busy={loading} className="space-y-4 tabular-nums">
      <h2 id="storage-title" className="text-base font-semibold tracking-tight text-foreground">Storage</h2>
      {totals ? (
        <>
          <div className={totals.has_file_storage ? 'grid gap-6 sm:grid-cols-2 sm:gap-10' : undefined}>
            <UsageRow label="Database size" bytes={totals.database_bytes}
              gb={totals.disk_capacity_gb ?? totals.disk_included_gb}
              basis={totals.disk_capacity_gb ? 'allocated disk' : 'included disk'} />
            {totals.has_file_storage && (
              <UsageRow label="Project files" bytes={totals.file_bytes}
                gb={totals.files_included_gb} basis="included across the organization" />
            )}
          </div>
          <p className="text-xs text-foreground-muted">
            Database size excludes system logs.{totals.has_file_storage && ' Supabase can expand the disk as needed.'}
          </p>
          <CompanyBreakdown companies={totals.companies} />
        </>
      ) : loading ? (
        <div className="grid gap-6 sm:grid-cols-2" aria-label="Loading storage usage">
          {[0, 1].map(i => <div key={i} className="h-20 rounded-md bg-border motion-safe:animate-pulse" />)}
        </div>
      ) : (
        <p role="status" className="text-sm text-foreground-muted">Storage usage unavailable. Refresh to try again.</p>
      )}
    </section>
  )
}
