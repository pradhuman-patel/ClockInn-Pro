'use client'

import React from 'react'
import { useVisibleSelection } from '@/hooks/useVisibleSelection'
import { cn } from '@/lib/cn'
import { focusRing, transitionUi } from './variants'

export interface TabItem {
  id: string
  label: React.ReactNode
  disabled?: boolean
}

export interface TabsProps {
  tabs: TabItem[]
  value: string
  onChange: (id: string) => void
  className?: string
  /** Visual style: underline (default) or pills */
  variant?: 'underline' | 'pills'
}

export function Tabs({ tabs, value, onChange, className, variant = 'underline' }: TabsProps) {
  const selectedRef = useVisibleSelection()
  if (variant === 'pills') {
    return (
      <div
        role="tablist"
        className={cn('inline-flex flex-wrap gap-1 rounded-control bg-border-subtle/60 p-1', className)}
      >
        {tabs.map((tab) => {
          const selected = tab.id === value
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              disabled={tab.disabled}
              onClick={() => onChange(tab.id)}
              className={cn(
                'rounded-control px-3 py-1.5 text-sm font-medium',
                focusRing,
                transitionUi,
                selected
                  ? 'bg-accent/10 text-accent'
                  : 'text-foreground-muted hover:text-foreground',
                tab.disabled && 'opacity-50 cursor-not-allowed'
              )}
            >
              {tab.label}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div role="tablist" data-selection-strip className={cn('flex max-w-full gap-4 overflow-x-auto border-b border-border px-1 pt-1 sm:gap-6', className)}>
      {tabs.map((tab) => {
        const selected = tab.id === value
        return (
          <button
            key={tab.id}
            ref={selected ? selectedRef : undefined}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
            className={cn(
              'shrink-0 whitespace-nowrap border-b-2 px-1 py-3 text-sm font-medium',
              focusRing,
              transitionUi,
              selected
                ? 'border-accent text-accent'
                : 'border-transparent text-foreground-muted hover:border-border hover:text-foreground',
              tab.disabled && 'opacity-50 cursor-not-allowed'
            )}
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}

export interface TabPanelsProps {
  value: string
  children: React.ReactNode
}

export function TabPanel({
  id,
  value,
  children,
  className,
}: {
  id: string
  value: string
  children: React.ReactNode
  className?: string
}) {
  if (id !== value) return null
  return (
    <div role="tabpanel" className={cn('pt-6', className)}>
      {children}
    </div>
  )
}

export function TabPanels({ value, children }: TabPanelsProps) {
  return <div>{children}</div>
}
