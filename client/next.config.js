/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000',
  },
  async redirects() {
    return [
      { source: '/admin/cash', destination: '/admin/drawer-log', permanent: true },
      { source: '/admin/cash-management', destination: '/admin/drawer-log', permanent: true },
      { source: '/admin/shift-log', destination: '/admin/drawer-log', permanent: true },
      { source: '/drawer-log', destination: '/admin/drawer-log', permanent: true },
      { source: '/shift-notes', destination: '/dashboard', permanent: true },
      { source: '/admin/common-log', destination: '/dashboard', permanent: true },
      { source: '/my/shift-notepad', destination: '/dashboard', permanent: true },
      { source: '/time-entries', destination: '/admin/punch-log', permanent: true },
      { source: '/employees/new', destination: '/employees/create', permanent: false },
    ]
  },
  async headers() {
    const api = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').origin
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'geolocation=(self), camera=(), microphone=(), payment=(), usb=()' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
        { key: 'Content-Security-Policy-Report-Only', value: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${api}; connect-src 'self' ${api}; worker-src 'self' blob:` },
      ],
    }]
  },
  async rewrites() {
    const api = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '')
    return [
      { source: '/favicon.ico', destination: '/favicon.svg' },
      { source: '/session-api/auth/:path*', destination: `${api}/api/v1/auth/:path*` },
      // The wildcard alone appends a slash for /me and triggers a backend redirect.
      { source: '/session-api/me', destination: `${api}/api/v1/me` },
      { source: '/session-api/me/:path+', destination: `${api}/api/v1/me/:path*` },
    ]
  },
  // Enable fast refresh and hot reload
  webpack: (config, { dev, isServer }) => {
    if (dev && !isServer) {
      // Force polling for better file watching (especially on Windows/WSL)
      // This ensures files are detected when saved
      config.watchOptions = {
        poll: 1000, // Check for file changes every second (Windows-friendly)
        aggregateTimeout: 200, // Shorter delay before rebuilding
        ignored: ['**/node_modules/**', '**/.git/**', '**/.next/**'], // Ignore these
        followSymlinks: false,
      }
    }
    return config
  },
  // Ensure Fast Refresh is enabled
  experimental: {
    // Fast Refresh is enabled by default in Next.js
  },
}

module.exports = nextConfig

