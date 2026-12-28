export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-2 font-semibold tracking-tight ${compact ? 'text-base' : 'text-xl'}`}>
      <svg aria-hidden="true" viewBox="0 0 32 32" fill="none" className={compact ? 'size-6' : 'size-8'}>
        <rect x="1" y="1" width="30" height="30" rx="7" fill="currentColor" />
        <path d="M23 10a9 9 0 1 0 0 12M16 10v6l5 2" className="stroke-page" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>ClockInn<span className="font-normal opacity-75"> Pro</span></span>
    </span>
  )
}
