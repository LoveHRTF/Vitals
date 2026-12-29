// vitalsd API 客户端。token：URL ?token= 优先，其次 localStorage；loopback 场景可无 token。
import type {
  Annotation, ConfigResponse, Frame, HistoryResponse, HubHost, Snapshot,
} from './types'

const TOKEN_KEY = 'vitals.token'

export function getUrlToken(): string | null {
  const p = new URLSearchParams(window.location.search)
  const t = p.get('token')
  if (t) {
    try { localStorage.setItem(TOKEN_KEY, t) } catch { /* ignore */ }
    return t
  }
  try { return localStorage.getItem(TOKEN_KEY) } catch { return null }
}

export function token(): string | null {
  return getUrlToken()
}

function authUrl(path: string): string {
  const t = token()
  if (!t) return path
  const sep = path.includes('?') ? '&' : '?'
  return `${path}${sep}token=${encodeURIComponent(t)}`
}

async function jget<T>(path: string): Promise<T> {
  const r = await fetch(authUrl(path), { headers: token() ? { Authorization: `Bearer ${token()}` } : {} })
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

async function jpost<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(authUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

export const api = {
  snapshot: () => jget<Snapshot>('/api/v1/snapshot'),
  device: () => jget<Snapshot['device']>('/api/v1/device'),
  config: () => jget<ConfigResponse>('/api/v1/config'),
  setConfig: (patch: Record<string, unknown>) => jpost<ConfigResponse>('/api/v1/config', patch),
  powerSudo: (enable: boolean) => jpost<{ ok: boolean; detail: string }>('/api/v1/power/sudo', { enable }),
  // 补22：root 特权助手（LaunchDaemon + unix socket）
  helperInstall: () => jpost<{ ok: boolean; detail: string }>('/api/v1/helper/install', {}),
  helperStatus: () => jget<{ installed: boolean; socket: boolean }>('/api/v1/helper/status'),
  clientLog: (obj: unknown) => {
    try {
      fetch(authUrl('/api/v1/client-log'), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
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
  hubHosts: () => jget<{ hosts: HubHost[] }>('/api/v1/hub/hosts'),
  hubSnapshot: (host: string) => jget<Snapshot & { hub_ts?: number }>(`/api/v1/hub/snapshot?host=${encodeURIComponent(host)}`),
  hubHistory: (host: string, from: number, to: number, step?: number) =>
    jget<HistoryResponse>(`/api/v1/hub/history?host=${encodeURIComponent(host)}&from=${from}&to=${to}${step ? `&step=${step}` : ''}`),
  /// 导出下载 URL（R2.3 功能 #4）：<a href> 直接下载 CSV/JSON
  exportUrl: (series: string[], from: number, to: number, format: 'csv' | 'json', filename?: string) =>
    authUrl(`/api/v1/export?series=${encodeURIComponent(series.join(','))}&from=${from}&to=${to}&format=${format}${filename ? `&filename=${encodeURIComponent(filename)}` : ''}`),
}

export function wsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const t = token()
  const base = `${proto}://${window.location.host}${path}`
  return t ? `${base}?token=${encodeURIComponent(t)}` : base
}

export type { Frame }