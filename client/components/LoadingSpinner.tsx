'use client'

import React from 'react'

interface LoadingSpinnerProps {
  size?: 'sm' | 'md' | 'lg'
  className?: string
  text?: string
  fullScreen?: boolean
}

export const LoadingSpinner: React.FC<LoadingSpinnerProps> = ({
  size = 'md',
  className = '',
  text,
  fullScreen = false,
}) => {
  const sizeClasses = {
    sm: 'h-2 w-12',
    md: 'h-3 w-24',
    lg: 'h-4 w-36',
  }

  const spinner = (
    <div role="status" aria-label={text || "Loading"} className={`flex flex-col items-center justify-center ${className}`}>
      <div
        className={`animate-pulse rounded-md bg-border ${sizeClasses[size]}`}
      />
      {text && (
        <p className={`mt-2 text-slate-600 ${size === 'sm' ? 'text-xs' : size === 'md' ? 'text-sm' : 'text-base'}`}>
          {text}
        </p>
      )}
    </div>
  )

  if (fullScreen) {
    return (
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50">
        {spinner}
      </div>
    )
  }

  return spinner
}

interface ButtonSpinnerProps {
  className?: string
}

export const ButtonSpinner: React.FC<ButtonSpinnerProps> = ({ className = '' }) => {
  return (
    <span
      className={`inline-block h-1.5 w-4 animate-pulse rounded-sm bg-current motion-reduce:animate-none ${className}`}
      role="status"
      aria-label="Working"
    />
  )
}
