'use client'

import Layout from '@/components/Layout'

export default function ApiKeysSettingsPage() {
  return (
    <Layout>
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">API keys</h1>
        <p className="mt-2 text-sm text-foreground-muted">API key creation and revocation aren’t available yet.</p>
      </div>
    </Layout>
  )
}
