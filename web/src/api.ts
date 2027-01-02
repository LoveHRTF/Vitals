import { APP_KEY } from './appKey'
import type {
  Annotation, ConfigResponse, Frame, HistoryResponse, Snapshot,
} from './types'

// Access token. Loopback on this Mac needs none. Other devices enter it on the login page or
// open a link with ?token=. It is kept in localStorage ("stay signed in") or sessionStorage.
// ?token= is removed from the address bar once read, so it stays out of history and screenshots.
const TOKEN_KEY = 'vitals.token'
let currentToken: string | null = null

function readStored(): string | null {
  try { return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY) } catch { return null }
}

/** null signs out. With remember=false the token lasts only as long as the tab. */
export function setToken(value: string | null, remember = true) {
  currentToken = value
  try {
    sessionStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(TOKEN_KEY)
    if (value) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, value)
  } catch { /* storage can fail in private mode: the token then lives in memory for this session */ }
}

;(() => {
  const url = new URL(window.location.href)
  const fromUrl = url.searchParams.get('token')
  if (fromUrl) {
    setToken(fromUrl)
    url.searchParams.delete('token')
    try { window.history.replaceState(null, '', url.pathname + url.search + url.hash) } catch { /* ignore */ }
  } else {
    currentToken = readStored()
  }
})()

export function token(): string | null {
  return currentToken
}

function authUrl(path: string): string {
  const t = token()
  if (!t) return path
  const sep = path.includes('?') ? '&' : '?'
  return `${path}${sep}token=${encodeURIComponent(t)}`
}

const authHeaders = (): Record<string, string> => ({
  ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
  ...(APP_KEY ? { 'X-Vitals-App': APP_KEY } : {}),
})

// A 401 on any request means the token was deleted: the UI goes back to the login page
let onUnauthorized: (() => void) | null = null
export function setUnauthorizedHandler(fn: (() => void) | null) { onUnauthorized = fn }

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const r = await fetch(authUrl(path), { ...init, headers: { ...init.headers, ...authHeaders() } })
  if (r.status === 401) onUnauthorized?.()
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

const jget = <T,>(path: string) => request<T>(path, {})
const jpost = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** Answer of GET /api/v1/auth: whether we are signed in, and how the login page should look. */
export interface AuthInfo {
  ok: boolean
  /** The request came from this Mac */
  local: boolean
  /** LAN access is on */
  lan: boolean
  theme: string
  color_scheme: string
  language: ConfigResponse['language']
}

/** An access token as listed in Settings. Only this Mac can read them. */
export interface AccessToken {
  id: string
  name: string
  token: string
  created: number
  last_used: number | null
}

export const api = {
  /** Asks whether this token (default: the stored one) is signed in. A refusal does not throw: the answer carries `ok`. */
  auth: async (candidate?: string): Promise<AuthInfo> => {
    const t = candidate ?? token()
    const r = await fetch('/api/v1/auth', { headers: t ? { Authorization: `Bearer ${t}` } : {}, cache: 'no-store' })
    if (!r.ok) throw new Error(`auth: ${r.status}`)
    return r.json()
  },
  tokens: () => jget<AccessToken[]>('/api/v1/tokens'),
  createToken: (name: string) => jpost<AccessToken[]>('/api/v1/tokens', { name }),
  deleteToken: (id: string) => request<AccessToken[]>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  snapshot: () => jget<Snapshot>('/api/v1/snapshot?history=0'),
  device: () => jget<Snapshot['device']>('/api/v1/device'),
  config: () => jget<ConfigResponse>('/api/v1/config'),
  setConfig: (patch: Record<string, unknown>) => jpost<ConfigResponse>('/api/v1/config', patch),
  powerSudo: (enable: boolean) => jpost<{ ok: boolean; detail: string }>('/api/v1/power/sudo', { enable }),
  // Root helper (LaunchDaemon + Unix socket)
  helperInstall: () => request<{ ok: boolean; detail: string }>('/api/v1/helper/install', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    signal: AbortSignal.timeout(135000),
  }),
  helperStatus: () => jget<{ installed: boolean; socket: boolean }>('/api/v1/helper/status'),
  clientLog: (obj: unknown) => {
    try {
      fetch(authUrl('/api/v1/client-log'), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', ...authHeaders() },
        body: JSON.stringify(obj),
        keepalive: true,
      }).catch(() => {})
    } catch { /* ignore */ }
  },
  history: (series: string[], from: number, to: number, step?: number) =>
    jget<HistoryResponse>(`/api/v1/history?series=${encodeURIComponent(series.join(','))}&from=${from}&to=${to}${step ? `&step=${step}` : '&step=auto'}`),
  annotations: (from: number, to: number) => jget<Annotation[]>(`/api/v1/annotations?from=${from}&to=${to}`),
  addAnnotation: (ts: number, text: string, tags: string[], region_from?: number | null, region_to?: number | null) =>
    jpost<Annotation>('/api/v1/annotations', { ts, text, tags, region_from: region_from ?? null, region_to: region_to ?? null }),
  smart: (bsd: string) => jget<Record<string, unknown> | null>(`/api/v1/smart/${encodeURIComponent(bsd)}`),
  // URL for an <a href> download
  exportUrl: (series: string[], from: number, to: number, format: 'csv' | 'json', filename?: string) =>
    authUrl(`/api/v1/export?series=${encodeURIComponent(series.join(','))}&from=${from}&to=${to}&format=${format}${filename ? `&filename=${encodeURIComponent(filename)}` : ''}`),
}

export function wsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const t = token()
  const base = `${proto}://${window.location.host}${path}`
  return t ? `${base}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(t)}` : base
}

export type { Frame }