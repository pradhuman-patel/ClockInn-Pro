'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'

import { Wordmark } from '@/components/Wordmark'

type AuthShellProps = {
  formTitle: string
  formDescription?: ReactNode
  footer?: ReactNode
  children: ReactNode
}

export function AuthShell({ formTitle, formDescription, footer, children }: AuthShellProps) {
  return (
    <main className="flex min-h-dvh flex-col bg-surface px-6 py-8 sm:bg-page sm:py-12">
      <div className="mx-auto my-auto w-full max-w-[448px]">
        <div className="mb-8 flex justify-center">
          <Link href="/login" aria-label="ClockInn Pro home"><Wordmark /></Link>
        </div>
        <section aria-labelledby="auth-title" className="sm:rounded-lg sm:border sm:border-border sm:bg-surface sm:p-10">
          <h1 id="auth-title" className="text-2xl font-semibold">{formTitle}</h1>
          {formDescription && <div className="mt-2 text-sm leading-6 text-foreground-muted">{formDescription}</div>}
          <div className="mt-8">{children}</div>
        </section>
        {footer && <footer className="mt-8 text-center text-xs text-foreground-muted">{footer}</footer>}
      </div>
    </main>
  )
}

export const authInputClass =
  'block w-full min-h-12 rounded-md border border-border bg-page px-3 py-3 text-base sm:text-sm text-foreground placeholder:text-foreground-subtle transition focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-60'

export const authLabelClass = 'mb-1.5 block text-sm font-medium text-foreground-muted'

export function AuthFieldError({ message }: { message?: string }) {
  if (!message) return null
  return (
    <p className="mt-1.5 flex items-start gap-1.5 text-sm text-danger">
      <svg className="mt-0.5 h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 20 20" aria-hidden>
        <path
          fillRule="evenodd"
          d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
          clipRule="evenodd"
        />
      </svg>
      <span>{message}</span>
    </p>
  )
}
