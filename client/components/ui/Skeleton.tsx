'use client'

import React from 'react'
import { cn } from '@/lib/cn'

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  width?: string | number
  height?: string | number
}

export function Skeleton({ className, width, height, style, ...props }: SkeletonProps) {
  return (
    <div
      className={cn(
        'animate-pulse rounded-control bg-border motion-reduce:animate-none',
        className
      )}
      style={{
        width,
        height,
        ...style,
      }}
      aria-hidden
      {...props}
    />
  )
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn('space-y-2', className)}>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton
          key={i}
          className={cn('h-3', i === lines - 1 ? 'w-4/5' : 'w-full')}
        />
      ))}
    </div>
  )
}

export function SkeletonCard({ className }: { className?: string }) {
  return (
    <div className={cn('surface-card p-6 space-y-4', className)}>
      <Skeleton className="h-5 w-1/3" />
      <SkeletonText lines={2} />
    </div>
  )
}

export function WorkspaceSkeleton({ full = false }: { full?: boolean }) {
  return (
    <div role="status" aria-label="Loading workspace" className="w-full">
      {full && <div className="flex h-16 items-center justify-between border-b border-border bg-surface px-6">
        <Skeleton className="h-6 w-32" /><Skeleton className="size-8 rounded-full" />
      </div>}
      <div className={cn('mx-auto max-w-6xl space-y-8', full && 'px-5 py-8 sm:px-8 lg:py-12')}>
        <div className="flex justify-between border-b border-border pb-6">
          <div className="space-y-3"><Skeleton className="h-3 w-24" /><Skeleton className="h-8 w-44" /></div>
          <Skeleton className="hidden h-10 w-28 sm:block" />
        </div>
        <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
          {[0, 1, 2, 3].map(i => <div className="space-y-3" key={i}>
            <Skeleton className="h-3 w-20" /><Skeleton className="h-7 w-16" />
          </div>)}
        </div>
        <div className="divide-y divide-border rounded-lg border border-border bg-surface">
          {[0, 1, 2, 3, 4].map(i => <div className="flex justify-between gap-4 p-4" key={i}>
            <Skeleton className="h-5 w-1/3" /><Skeleton className="hidden h-5 w-1/4 sm:block" /><Skeleton className="h-5 w-16" />
          </div>)}
        </div>
      </div>
    </div>
  )
}

export function AuthSkeleton() {
  return (
    <div role="status" aria-label="Loading form" className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-8 px-6">
      <Skeleton className="mx-auto h-8 w-40" />
      <div className="space-y-6 sm:rounded-lg sm:border sm:border-border sm:bg-surface sm:p-10">
        <Skeleton className="h-7 w-44" />
        {[0, 1].map(i => <div key={i} className="space-y-2"><Skeleton className="h-4 w-24" /><Skeleton className="h-12" /></div>)}
        <Skeleton className="h-12" />
      </div>
    </div>
  )
}

export function KeypadSkeleton() {
  return (
    <div role="status" aria-label="Loading keypad" className="mx-auto w-full max-w-[260px] space-y-8">
      <Skeleton className="mx-auto h-7 w-40" />
      <Skeleton className="mx-auto h-4 w-24" />
      <div className="grid grid-cols-3 gap-3">
        {Array.from({ length: 12 }, (_, i) => <Skeleton className="h-16" key={i} />)}
      </div>
    </div>
  )
}

export function DetailSkeleton({ schedule = false }: { schedule?: boolean }) {
  return (
    <div role="status" aria-label="Loading details" className="mx-auto w-full max-w-6xl space-y-8">
      <Skeleton className="h-8 w-48" />
      {schedule ? (
        <div className="grid grid-cols-7 gap-2">
          {Array.from({ length: 7 }, (_, i) => <div className="space-y-3" key={i}>
            <Skeleton className="h-6" /><Skeleton className="h-64" />
          </div>)}
        </div>
      ) : (
        <div className="grid gap-6 rounded-lg border border-border bg-surface p-6 sm:grid-cols-2">
          {[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="space-y-2">
            <Skeleton className="h-4 w-24" /><Skeleton className="h-10" />
          </div>)}
        </div>
      )}
    </div>
  )
}

export function ListRowsSkeleton({ label, count = 4 }: { label: string; count?: number }) {
  return (
    <div role="status" aria-label={label} className="divide-y divide-border">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-4 px-4 py-4">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-2/3" />
          </div>
          <Skeleton className="h-5 w-16" />
        </div>
      ))}
    </div>
  )
}
