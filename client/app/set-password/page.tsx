'use client'

import { Skeleton } from '@/components/ui/Skeleton'

import { useState, useEffect, useRef, Suspense } from 'react'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import Link from 'next/link'
import api from '@/lib/api'
import logger from '@/lib/logger'

const setPasswordSchema = z.object({
  password: z.string().min(8, 'Password must be at least 8 characters'),
  confirmPassword: z.string().min(8, 'Password must be at least 8 characters'),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
}).refine((data) => {
  if (!/[A-Z]/.test(data.password)) return false
  if (!/[a-z]/.test(data.password)) return false
  if (!/[0-9]/.test(data.password)) return false
  return /[^A-Za-z0-9]/.test(data.password)
}, {
  message: "Use uppercase and lowercase letters, a number, and a special character.",
  path: ["password"],
})

type SetPasswordForm = z.infer<typeof setPasswordSchema>

function SetPasswordContent() {
  const router = useRouter()
  const loaded = useRef(false)
  const [token, setToken] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [linkInvalid, setLinkInvalid] = useState(false)
  const [success, setSuccess] = useState(false)
  const [userName, setUserName] = useState<string>('')
  const [loadingUserInfo, setLoadingUserInfo] = useState(true)

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SetPasswordForm>({
    resolver: zodResolver(setPasswordSchema),
  })

  useEffect(() => {
    if (loaded.current) return
    loaded.current = true
    // New invitations use the fragment. Keep already emailed query links working.
    const url = new URL(window.location.href)
    const tokenParam = new URLSearchParams(url.hash.slice(1)).get('token') || url.searchParams.get('token')
    if (tokenParam) {
      window.history.replaceState(window.history.state, '', url.pathname)
      setToken(tokenParam)
      fetchUserInfo(tokenParam)
    } else {
      setError('Invalid or missing link. Ask your administrator to send a new invite.')
      setLinkInvalid(true)
      setLoadingUserInfo(false)
    }
  }, [])

  const fetchUserInfo = async (tokenParam: string) => {
    try {
      const response = await api.post('/auth/set-password/info', { token: tokenParam })
      setUserName(response.data.name || '')
      setLinkInvalid(false)
      setLoadingUserInfo(false)
    } catch (err: any) {
      logger.error('Failed to fetch user info', err as Error)
      const detail = err.response?.data?.detail
      setError(
        typeof detail === 'string'
          ? detail
          : 'This link is invalid or has expired. Ask your administrator to resend the invite.',
      )
      setLinkInvalid(true)
      setLoadingUserInfo(false)
    }
  }

  const onSubmit = async (data: SetPasswordForm) => {
    if (!token || linkInvalid) {
      setError('Invalid or missing link. Ask your administrator to send a new invite.')
      return
    }

    setLoading(true)
    setError(null)

    try {
      await api.post('/auth/set-password', {
        token,
        password: data.password,
      })

      setToken('')
      setSuccess(true)
      logger.info('Password set successfully')

      setTimeout(() => {
        router.push('/login')
      }, 2000)
    } catch (err: any) {
      logger.error('Failed to set password', err as Error)

      if (!err.response) {
        setError('Network error. Please check your connection and try again.')
      } else {
        const errorMessage =
          err.response?.data?.detail || 'Failed to set password. Please try again.'
        setError(typeof errorMessage === 'string' ? errorMessage : 'Failed to set password.')
        if (err.response?.status === 400 || err.response?.status === 401) {
          setLinkInvalid(true)
        }
      }
    } finally {
      setLoading(false)
    }
  }

  if (success) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-md w-full space-y-8">
          <div className="bg-surface rounded-lg border border-border p-5 sm:p-8 text-center">
            <div className="mb-4">
              <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-md bg-green-100">
                <svg className="h-6 w-6 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 mb-2">Password Set Successfully!</h1>
            <p className="text-slate-600 mb-4">
              Your password has been set. Redirecting to login...
            </p>
          </div>
        </div>
      </div>
    )
  }

  if (loadingUserInfo) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center">
          <Skeleton className="mx-auto h-3 w-40" />
          <div className="mt-4 text-slate-600">Loading...</div>
        </div>
      </div>
    )
  }

  if (linkInvalid) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-md w-full rounded-lg border border-border bg-surface p-8 shadow-none text-center">
          <h1 className="text-xl font-semibold text-slate-900 mb-2">Link unavailable</h1>
          <p className="text-sm text-slate-600 mb-6">
            {error ||
              'This invite link is invalid or has expired (links are valid for 48 hours). Ask your administrator to resend it.'}
          </p>
          <Link
            href="/login"
            className="inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Back to login
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-8">
        <div className="bg-surface rounded-lg border border-border p-5 sm:p-8">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold text-slate-900 mb-2">
              {userName ? `Welcome, ${userName}!` : 'Set Your Password'}
            </h1>
            <p className="text-slate-600">
              Please set a password for your account to get started.
            </p>
          </div>

          {error && (
            <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
            <div>
              <label htmlFor="password" className="block text-sm font-medium text-slate-700 mb-2">
                New Password
              </label>
              <input
                {...register('password')}
                type="password"
                id="password"
                className="w-full px-4 py-2 border border-border bg-page rounded-md focus:ring-2 focus:ring-accent focus:border-accent"
                placeholder="Enter your password"
                disabled={loading || !token}
              />
              {errors.password && (
                <p className="mt-1 text-sm text-red-600">{errors.password.message}</p>
              )}
              <p className="mt-1 text-xs text-slate-500">
                Must be at least 8 characters with uppercase, lowercase, and a number
              </p>
            </div>

            <div>
              <label htmlFor="confirmPassword" className="block text-sm font-medium text-slate-700 mb-2">
                Confirm Password
              </label>
              <input
                {...register('confirmPassword')}
                type="password"
                id="confirmPassword"
                className="w-full px-4 py-2 border border-border bg-page rounded-md focus:ring-2 focus:ring-accent focus:border-accent"
                placeholder="Confirm your password"
                disabled={loading || !token}
              />
              {errors.confirmPassword && (
                <p className="mt-1 text-sm text-red-600">{errors.confirmPassword.message}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loading || !token}
              className="w-full py-3 bg-accent text-white rounded-md font-semibold hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-none"
            >
              {loading ? 'Setting Password...' : 'Set Password'}
            </button>
          </form>

          <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
            <p className="text-xs text-blue-800">
              <strong>Note:</strong> This link expires in 48 hours and can only be used once. If you
              need a new link, contact your administrator (Employees → Resend invite).
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function SetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50">
          <Skeleton className="mx-auto h-3 w-40" />
        </div>
      }
    >
      <SetPasswordContent />
    </Suspense>
  )
}
