import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { Inter } from 'next/font/google'
import './globals.css'
import { SessionBoundary } from '@/components/SessionBoundary'
import { ToastProvider } from '@/components/Toast'
import { ConsoleFilter } from '@/components/ConsoleFilter'
import { ThemeProvider, themeInitScript } from '@/lib/theme/ThemeProvider'

const inter = Inter({ subsets: ['latin'] })

export const metadata: Metadata = {
  title: 'ClockInn - Time & Attendance',
  description: 'Multi-tenant clock-in/clock-out system',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/icon', type: 'image/png', sizes: '32x32' },
    ],
    shortcut: '/favicon.svg',
  },
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const nonce = (await headers()).get('x-nonce') || undefined
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className={inter.className}>
        <ConsoleFilter />
        <ThemeProvider>
          <ToastProvider><SessionBoundary>{children}</SessionBoundary></ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
