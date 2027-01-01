import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios'
import { isTokenExpiringSoon, isTokenExpired, getTokenExpirationTime } from './tokenManager'

const API_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '')
const apiBase = `${API_URL}/api/v1`

// Token refresh interval (check every 5 minutes)
let tokenRefreshInterval: NodeJS.Timeout | null = null
let refreshWarningShown = false

// Create axios instance (withCredentials so refresh token cookie is sent)
const api = axios.create({
  baseURL: apiBase,
  allowAbsoluteUrls: false,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true,
})

// Keep bearer credentials in memory. Use a first-party HttpOnly cookie for refresh.
const sessionBase = process.env.NODE_ENV === 'production' ? '/session-api' : apiBase
let accessToken: string | null = null
let sessionVersion = 0

// Helper function to validate JWT token format
const isValidJWTFormat = (token: string | null): boolean => {
  if (!token || typeof token !== 'string') return false
  // JWT tokens have 3 parts separated by dots
  const parts = token.split('.')
  if (parts.length !== 3) return false
  // Each part should be non-empty
  return parts.every(part => part.length > 0)
}

if (typeof window !== 'undefined') {
  try { window.localStorage.removeItem('access_token') } catch { /* storage disabled */ }
}

export const setTokens = (access: string, _refresh?: string | null) => {
  if (isValidJWTFormat(access)) {
    sessionVersion++
    accessToken = access
  }
}

export const clearTokens = () => {
  sessionVersion++
  accessToken = null
}
export const getAccessToken = () => accessToken

/** Refresh token is in HttpOnly cookie; not readable by JS. Used only to decide whether to call refresh endpoint. */
export const getRefreshToken = (): string | null => {
  return null
}

/**
 * Single-flight refresh. Refresh tokens rotate server-side — concurrent refresh calls race and
 * the loser gets 401, which previously cleared the session and redirected to login.
 */
let refreshPromise: Promise<string> | null = null

async function performTokenRefresh(): Promise<string> {
  if (refreshPromise) return refreshPromise

  const version = sessionVersion
  const rotate = async () => {
    if (version !== sessionVersion) throw new Error('Session changed')
    const { data } = await axios.post(`${sessionBase}/auth/refresh`, {}, { withCredentials: true })
    if (!isValidJWTFormat(data.access_token)) throw new Error('Invalid refresh response')
    if (version !== sessionVersion) throw new Error('Session changed')
    accessToken = data.access_token
    refreshWarningShown = false
    return data.access_token as string
  }
  const rotating = typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('clockinn-refresh', rotate)
    : rotate()
  refreshPromise = Promise.resolve(rotating).finally(() => { refreshPromise = null })
  return refreshPromise
}

function redirectToLogin(expired: boolean) {
  if (typeof window === 'undefined') return
  const path = expired ? '/login?expired=true' : '/login'
  if (window.location.pathname.startsWith('/login')) return
  window.location.href = path
}

/**
 * Proactively refresh access token if it's expiring soon.
 * Does NOT redirect on failure — only the 401 response interceptor should end the session,
 * so a flaky background refresh cannot log the user out mid-page.
 */
async function refreshTokenIfNeeded(): Promise<boolean> {
  const currentAccessToken = getAccessToken()

  if (currentAccessToken && !isTokenExpiringSoon(currentAccessToken, 2)) {
    return true
  }

  try {
    await performTokenRefresh()
    return true
  } catch {
    return false
  }
}

/**
 * Check refresh token expiration and show warning.
 * We cannot read the HttpOnly refresh cookie, so we only warn based on access token expiry or rely on 401 from refresh.
 */
function checkRefreshTokenExpiration(): void {
  if (typeof window === 'undefined') return

  const currentAccessToken = getAccessToken()
  if (!currentAccessToken) return

  if (isTokenExpired(currentAccessToken)) {
    return
  }

  if (isTokenExpiringSoon(currentAccessToken, 5)) {
    const timeUntilExpiry = getTokenExpirationTime(currentAccessToken)
    if (timeUntilExpiry && timeUntilExpiry <= 300 && !refreshWarningShown) {
      // Soft warning only — session is still valid until refresh cookie expires
      refreshWarningShown = true
    }
  }
}

/**
 * Start proactive token refresh interval
 */
export function startTokenRefreshInterval(): void {
  if (typeof window === 'undefined') return
  
  if (tokenRefreshInterval) {
    clearInterval(tokenRefreshInterval)
  }

  tokenRefreshInterval = setInterval(() => {
    refreshTokenIfNeeded()
    checkRefreshTokenExpiration()
  }, 5 * 60 * 1000)

  refreshTokenIfNeeded()
  checkRefreshTokenExpiration()
}

/**
 * Stop proactive token refresh interval
 */
export function stopTokenRefreshInterval(): void {
  if (tokenRefreshInterval) {
    clearInterval(tokenRefreshInterval)
    tokenRefreshInterval = null
  }
}

// Function to initialize and refresh token if needed
export const initializeAuth = async (): Promise<boolean> => {
  if (typeof window === 'undefined') return false

  // No valid access token or expired: try refresh via HttpOnly cookie
  if (!accessToken || isTokenExpired(accessToken)) {
    try {
      await performTokenRefresh()
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 401) {
        clearTokens()
        stopTokenRefreshInterval()
        return false
      }
      throw error
    }
  }
  startTokenRefreshInterval()
  return true
}

// Request interceptor to add access token
api.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    // This client carries session credentials. Only accept app API paths,
    // including on retries, and never take an origin from a caller.
    const path = config.url || ''
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\r\n\t]/.test(path)) {
      throw new Error('Expected a ClockInn API path')
    }
    config.baseURL = /^\/(auth|me)([/?]|$)/.test(path) ? sessionBase : apiBase
    config.allowAbsoluteUrls = false

    // FormData must set multipart boundary automatically (do not force application/json)
    if (config.data instanceof FormData && config.headers) {
      delete (config.headers as Record<string, unknown>)['Content-Type']
    }

    Object.assign(config, { sessionVersion })
    const token = getAccessToken()
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error)
)

api.interceptors.response.use(
  (response) => {
    if (process.env.NODE_ENV === 'development' && response.config.url?.includes('/auth/refresh')) {
      console.log('=== TOKEN REFRESH SUCCESS ===')
    }
    return response
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean; sessionVersion?: number }
    
    if (!originalRequest) return Promise.reject(error)
    // Handle email verification required (403 with specific error)
    if (error.response?.status === 403) {
      const responseData = error.response?.data as any
      const detail = responseData?.detail
      const detailError = (typeof detail === 'object' && detail !== null && 'error' in detail)
        ? detail.error
        : null
      const bodyString = responseData ? JSON.stringify(responseData) : ''
      const isVerificationRequired =
        detailError === 'EMAIL_VERIFICATION_REQUIRED' ||
        detail === 'EMAIL_VERIFICATION_REQUIRED' ||
        responseData?.error === 'EMAIL_VERIFICATION_REQUIRED' ||
        bodyString.includes('EMAIL_VERIFICATION_REQUIRED')

      if (isVerificationRequired) {
        const customError = error as any
        customError.isVerificationRequired = true
        customError.verificationEmail = (typeof detail === 'object' && detail !== null && 'email' in detail)
          ? detail.email
          : responseData?.email || null
        customError.verificationMessage = (typeof detail === 'object' && detail !== null && 'message' in detail)
          ? detail.message
          : 'Please verify your email to continue.'
        return Promise.reject(error)
      }
    }
    
    // A failed public PIN check must never refresh a browser session or retry a punch.
    const isAuthEndpoint = /^\/(auth\/(login|register-company|logout)|kiosk\/.*|time\/punch(-by-pin)?)($|\?)/.test(originalRequest.url || '')
    if (
      (error.response?.status === 401 || (error.response?.status === 403 && (error.response.data as any)?.detail === 'Not authenticated')) &&
      originalRequest.sessionVersion === sessionVersion &&
      !originalRequest._retry &&
      !originalRequest.url?.includes('/auth/refresh') &&
      !isAuthEndpoint
    ) {
      originalRequest._retry = true
      // A late response can belong to the previous token. Reuse the completed
      // rotation instead of rotating the single-use refresh cookie again.
      const sent = originalRequest.headers.Authorization
      try {
        const token = accessToken && sent !== `Bearer ${accessToken}`
          ? accessToken
          : await performTokenRefresh()
        originalRequest.headers.Authorization = `Bearer ${token}`
        return api(originalRequest)
      } catch (refreshError) {
        if (originalRequest.sessionVersion === sessionVersion && axios.isAxiosError(refreshError) && refreshError.response?.status === 401) {
          clearTokens()
          stopTokenRefreshInterval()
          redirectToLogin(true)
        }
        return Promise.reject(refreshError)
      }
    }

    return Promise.reject(error)
  }
)

// --- Developer portal typed helpers ---

export type CompanyCreateWithAdminPayload = {
  name: string
  timezone?: string
  address?: string | null
  phone?: string | null
  email?: string | null
  email_verification_required?: boolean
  admin_name: string
  admin_email: string
  admin_pin?: string | null
}

export type TenantUserCreatePayload = {
  name: string
  email: string
  password?: string | null
  role: string
  pin?: string | null
  pay_rate?: number | null
  pay_method?: 'HOURLY' | 'SALARIED' | 'PER_ROOM'
  email_verified?: boolean
}

export async function createCompanyWithAdmin(
  payload: CompanyCreateWithAdminPayload,
): Promise<{
  company: { id: string; name: string; slug: string; kiosk_enabled: boolean; created_at: string }
  admin: { id: string; name: string; email: string; role: string }
  password_setup_email_sent: boolean
}> {
  const res = await api.post('/developer/companies', payload)
  return res.data
}

export async function createUserInCompany(
  companyId: string,
  payload: TenantUserCreatePayload,
): Promise<{
  user: { id: string; name: string; email: string; role: string; company_id: string | null }
  temp_password: string | null
  password_setup_email_sent: boolean
}> {
  const res = await api.post(`/developer/companies/${companyId}/users`, payload)
  return res.data
}

export default api

