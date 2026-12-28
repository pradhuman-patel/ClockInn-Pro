'use client'

import { ButtonSpinner } from '@/components/LoadingSpinner'

import React from 'react'
import { cn } from '@/lib/cn'
import { disabledStyles, focusRing, transitionUi } from './variants'

const variantStyles = {
  primary:
    'bg-accent text-white hover:bg-accent-hover active:opacity-80 shadow-none',
  secondary:
    'border border-border bg-surface text-foreground hover:bg-border-subtle/80 active:opacity-80',
  ghost: 'text-foreground-muted hover:bg-border-subtle/60 hover:text-foreground',
  danger: 'bg-red-700 text-white hover:bg-red-800 active:opacity-80 shadow-none',
} as const

const sizeStyles = {
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-control',
  md: 'h-10 px-4 text-sm gap-2 rounded-control',
  lg: 'h-12 px-5 text-sm gap-2 rounded-control',
} as const

export type ButtonVariant = keyof typeof variantStyles
export type ButtonSize = keyof typeof sizeStyles

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  leftIcon?: React.ReactNode
  rightIcon?: React.ReactNode
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = 'primary',
      size = 'md',
      loading = false,
      disabled,
      leftIcon,
      rightIcon,
      children,
      type = 'button',
      ...props
    },
    ref
  ) => {
    const isDisabled = disabled || loading

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={loading}
        className={cn(
          'inline-flex items-center justify-center font-medium',
          focusRing,
          transitionUi,
          disabledStyles,
          variantStyles[variant],
          sizeStyles[size],
          className
        )}
        {...props}
      >
        {loading ? (
          <ButtonSpinner />
        ) : (
          leftIcon
        )}
        {children}
        {!loading && rightIcon}
      </button>
    )
  }
)
Button.displayName = 'Button'
