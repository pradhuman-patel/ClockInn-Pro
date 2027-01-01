export interface StorageTotals {
  database_bytes: number | null
  disk_capacity_gb: number | null
  disk_included_gb: number | null
  has_file_storage: boolean
  file_bytes: number | null
  files_included_gb: number | null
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
