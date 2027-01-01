'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { isAxiosError } from 'axios'
import { Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/Toast'
import api from '@/lib/api'

const endpoint = '/admin/payroll/cpa-email'
const field = 'mt-1.5 block w-full rounded-md border border-border bg-page px-3 py-2 text-base font-normal text-foreground focus-visible:ring-2 focus-visible:ring-accent sm:text-sm'

type Preferences = {
  configured: boolean
  sender: string | null
  recipient: string
  recipient_name: string
  template: string
}

type Preview = Preferences & {
  subject: string
  body: string
  filename: string
  previous: null | { id: string; sender: string; recipient: string; at: string; pending: boolean; sent: boolean }
}

function errorMessage(error: unknown, fallback: string) {
  if (isAxiosError(error)) {
    const data = error.response?.data
    if (data?.errors?.[0]?.message) return data.errors[0].message
    if (typeof data?.detail === 'string') return data.detail
  }
  return fallback
}

export function CpaEmailSettings() {
  const [prefs, setPrefs] = useState<Preferences>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const toast = useToast()

  useEffect(() => {
    api.get<Preferences>(endpoint).then(res => setPrefs(res.data))
      .catch(() => setError('Could not load CPA email settings. Reload to try again.'))
  }, [])

  async function update(action: 'connect' | 'disconnect' | 'save') {
    if (!prefs || busy) return
    setBusy(action)
    setError('')
    try {
      if (action === 'connect') {
        const { data } = await api.post(endpoint + '/connect')
        sessionStorage.setItem('cpa-gmail-state', data.state)
        window.location.assign(data.url)
        return
      }
      if (action === 'disconnect') {
        const { data } = await api.delete(endpoint + '/connection')
        setPrefs({ ...prefs, sender: null })
        if (data.revoked) toast.success('Gmail disconnected.')
        else toast.warning('Disconnected locally. Remove ClockInn access in your Google Account too.')
      } else {
        const { recipient_name, recipient, template } = prefs
        const { data } = await api.put(endpoint, { recipient_name, recipient, template })
        setPrefs(data)
        toast.success('CPA email settings saved.')
      }
    } catch (e) {
      setError(errorMessage(e, 'Could not update CPA email settings. Try again.'))
    } finally {
      setBusy('')
    }
  }

  if (!prefs) return <p role="status">{error || 'Loading CPA email settings…'}</p>
  return (
    <section className="max-w-2xl space-y-6 py-4 text-sm text-foreground">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">CPA email</h2>
        <p className="mt-1 text-foreground-muted">These settings apply to your account at this company.</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-border py-4">
        <div className="min-w-0">
          <h3 className="font-medium">Send from</h3>
          <p className="mt-1 break-all text-foreground-muted">{prefs.sender || 'Connect your Gmail account.'}</p>
        </div>
        {prefs.sender ? (
          <Button variant="secondary" disabled={!!busy} loading={busy === 'disconnect'} onClick={() => update('disconnect')}>Disconnect</Button>
        ) : prefs.configured && (
          <Button disabled={!!busy} loading={busy === 'connect'} onClick={() => update('connect')}>Connect Gmail</Button>
        )}
        {!prefs.configured && <p role="status" className="w-full text-foreground-muted">Gmail sending needs to be configured on the server.</p>}
      </div>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); update('save') }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="font-medium">CPA name (optional)
            <input className={field} maxLength={120} value={prefs.recipient_name} onChange={e => setPrefs({ ...prefs, recipient_name: e.target.value })} />
          </label>
          <label className="font-medium">CPA email address
            <input className={field} type="email" required maxLength={320} value={prefs.recipient} onChange={e => setPrefs({ ...prefs, recipient: e.target.value })} />
          </label>
        </div>
        <label className="block font-medium">Default message
          <textarea className={field} rows={6} required maxLength={3000} value={prefs.template} onChange={e => setPrefs({ ...prefs, template: e.target.value })} />
        </label>
        <p className="text-foreground-muted">Use {'{name}'} for the CPA and {'{period}'} for the pay period.</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <Button type="submit" disabled={!!busy} loading={busy === 'save'}>Save settings</Button>
      </form>
    </section>
  )
}

// Drafts can only send a server-generated sample. Never pass a payroll ID here.
export function DraftCpa({ disabled }: { disabled: boolean }) {
  const [prefs, setPrefs] = useState<Preferences>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const toast = useToast()
  const ready = prefs?.configured && prefs.sender && prefs.recipient

  async function open() {
    setBusy(true)
    setError('')
    setConfirmed(false)
    try {
      setPrefs((await api.get<Preferences>(endpoint)).data)
    } catch (e) {
      toast.error(errorMessage(e, 'Could not load CPA email settings.'))
    } finally {
      setBusy(false)
    }
  }

  async function sendSample() {
    if (busy || !prefs || !ready || !confirmed) return
    setBusy(true)
    setError('')
    try {
      await api.post(endpoint + '/test', { sender: prefs.sender, recipient: prefs.recipient })
      toast.success('Gmail accepted the sample email to ' + prefs.recipient + '.')
      setPrefs(undefined)
    } catch (e) {
      setConfirmed(false)
      setError(errorMessage(e, 'Send unconfirmed. Check Gmail Sent before trying again.'))
    } finally {
      setBusy(false)
    }
  }

  function close() {
    if (!busy) setPrefs(undefined)
  }

  return (
    <>
      <Button variant="secondary" disabled={disabled || busy} loading={busy && !prefs} onClick={open}>Send to CPA</Button>
      {prefs && (
        <Modal open title="Send to CPA" onClose={close} hideClose={busy}
          description="Finalize payroll to send the real workbook. You can send a sample while this run is a draft."
          footer={<>
            <Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
            {ready && <Button disabled={!confirmed} loading={busy} onClick={sendSample}>Send test email</Button>}
          </>}>
          <div className="max-h-[45dvh] space-y-4 overflow-y-auto text-sm text-foreground">
            {ready ? (
              <>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
                  <dt className="text-foreground-muted">From</dt><dd className="break-all">{prefs.sender}</dd>
                  <dt className="text-foreground-muted">To</dt><dd className="break-all">{prefs.recipient}</dd>
                  <dt className="text-foreground-muted">Subject</dt><dd>[TEST] ClockInn CPA payroll sample</dd>
                </dl>
                <div className="flex items-start gap-2 rounded-md border border-border p-3">
                  <Paperclip size={16} aria-hidden className="mt-0.5 shrink-0" />
                  <div className="break-all">TEST_sample_payroll_cpa.xlsx
                    <p className="break-normal text-foreground-muted">Fictional employees and amounts only</p>
                  </div>
                </div>
                <label className="flex items-start gap-2 font-medium">
                  <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy}
                    onChange={event => setConfirmed(event.target.checked)} />
                  Send this test to the saved CPA address
                </label>
              </>
            ) : (
              <>
                <p>{prefs.configured ? 'Connect Gmail and save a CPA email address to send a sample.' : 'Gmail sending needs to be configured on the server.'}</p>
                <Link className="block text-accent underline" href="/settings?tab=cpa">CPA email settings</Link>
              </>
            )}
            {error && <p role="alert" className="text-danger">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  )
}

export function SendToCpa({ runId, disabled }: { runId: string; disabled: boolean }) {
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const toast = useToast()
  const path = '/admin/payroll/runs/' + runId + '/cpa-email'
  const previous = preview?.previous
  const ready = preview?.configured && preview.sender

  async function open() {
    setBusy(true)
    setConfirmed(false)
    setError('')
    try {
      setPreview((await api.get<Preview>(path)).data)
    } catch (e) {
      toast.error(errorMessage(e, 'Could not prepare the email.'))
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    if (!preview || busy || !ready || (previous && (!confirmed || previous.pending))) return
    setBusy(true)
    setError('')
    const { sender, recipient, subject, body } = preview
    try {
      await api.post(path, { sender, recipient, subject, body, resend_of: previous?.id })
      toast.success('Gmail accepted the email to ' + recipient + '.')
      setPreview(undefined)
    } catch (e) {
      setError(errorMessage(e, 'Send unconfirmed. Check Gmail Sent before trying again.'))
    } finally {
      setBusy(false)
    }
  }

  function close() {
    if (!busy) setPreview(undefined)
  }

  return (
    <>
      <Button disabled={disabled || busy} onClick={open} loading={!preview && busy}>Send to CPA</Button>
      {preview && (
        <Modal open onClose={close} title="Send to CPA" size="lg" hideClose={busy}
          footer={<>
            <Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
            {ready && <Button type="submit" form="cpa-send" loading={busy} disabled={!!previous && (previous.pending || !confirmed)}>
              {previous ? 'Send again' : 'Send to CPA'}
            </Button>}
          </>}>
          {!ready ? (
            <div className="space-y-3 text-sm">
              <p>{preview.configured ? 'Connect your Gmail account before sending payroll.' : 'Gmail sending needs to be configured on the server.'}</p>
              <Link className="block text-accent underline" href="/settings?tab=cpa">CPA email settings</Link>
            </div>
          ) : (
            <form id="cpa-send" className="max-h-[calc(100dvh-14rem)] space-y-4 overflow-y-auto p-1 text-sm text-foreground"
              onSubmit={event => { event.preventDefault(); send() }}>
              <p className="break-all text-foreground-muted">From <span className="text-foreground">{preview.sender}</span></p>
              <label className="block font-medium">To
                <input type="email" required maxLength={320} className={field} value={preview.recipient} onChange={e => setPreview({ ...preview, recipient: e.target.value })} />
              </label>
              <label className="block font-medium">Subject
                <input required maxLength={180} className={field} value={preview.subject} onChange={e => setPreview({ ...preview, subject: e.target.value })} />
              </label>
              <label className="block font-medium">Message
                <textarea required maxLength={5000} rows={5} className={field} value={preview.body} onChange={e => setPreview({ ...preview, body: e.target.value })} />
              </label>
              <div className="flex items-start gap-2 rounded-md border border-border p-3">
                <Paperclip size={16} aria-hidden className="mt-0.5 shrink-0" />
                <div className="break-all">{preview.filename}<p className="text-foreground-muted">Check payments only</p></div>
              </div>
              {previous && (
                <div className="space-y-2 rounded-md border border-border bg-page p-3">
                  <p className="break-words">{previous.sent ? 'Already sent' : previous.pending ? 'Sending' : 'Send unconfirmed'} from {previous.sender} to {previous.recipient} · {new Date(previous.at).toLocaleString()}</p>
                  {previous.pending ? <p>Reopen the preview in a few minutes.</p> : (
                    <label className="flex items-center gap-2 font-medium">
                      <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                      {previous.sent ? 'Send another copy' : 'I checked Gmail Sent and want to send again'}
                    </label>
                  )}
                </div>
              )}
            </form>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
        </Modal>
      )}
    </>
  )
}
