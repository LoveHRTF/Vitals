// vitalsd API 客户端。
import type {
  Annotation, ConfigResponse, Frame, HistoryResponse, Snapshot,
} from './types'

// ---- 访问 token ----
// 这台 Mac 上打开（loopback）不需要 token。别的设备第一次打开会看到登录页，在那里输入 token；
// 也可以直接打开带 ?token= 的链接。token 记在浏览器里（勾了“保持登录”存 localStorage，否则只存这个标签页），
// 地址栏里的 ?token= 读完就去掉，不留在历史记录和截图里。
const TOKEN_KEY = 'vitals.token'
let currentToken: string | null = null

function readStored(): string | null {
  try { return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY) } catch { return null }
}

/** 记下 token（null = 退出登录）。remember=false 时关掉标签页就忘 */
export function setToken(value: string | null, remember = true) {
  currentToken = value
  try {
    sessionStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(TOKEN_KEY)
    if (value) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, value)
  } catch { /* 隐私模式下存不了：这次会话里还在内存里 */ }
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

const authHeaders = (): Record<string, string> => (token() ? { Authorization: `Bearer ${token()}` } : {})

// 任何请求被拒（401）= token 被删掉或轮换了：交给界面回到登录页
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

/** GET /api/v1/auth 的回答：登录了没有，以及登录页该长什么样 */
export interface AuthInfo {
  ok: boolean
  /** 请求来自这台 Mac 本机 */
  local: boolean
  /** 局域网访问开着 */
  lan: boolean
  theme: string
  color_scheme: string
  language: 'en' | 'zh'
}

/** 设置页里的一个访问 token（只有本机能取到） */
export interface AccessToken {
  id: string
  name: string
  token: string
  created: number
  last_used: number | null
}

export const api = {
  /** 问服务端：带着这个 token（缺省用记住的那个）算不算已登录。不抛 401，回答里有 ok */
  auth: async (candidate?: string): Promise<AuthInfo> => {
    const t = candidate ?? token()
    const r = await fetch('/api/v1/auth', { headers: t ? { Authorization: `Bearer ${t}` } : {}, cache: 'no-store' })
    if (!r.ok) throw new Error(`auth: ${r.status}`)
    return r.json()
  },
  tokens: () => jget<AccessToken[]>('/api/v1/tokens'),
  createToken: (name: string) => jpost<AccessToken[]>('/api/v1/tokens', { name }),
  rotateToken: (id: string) => jpost<AccessToken[]>(`/api/v1/tokens/${encodeURIComponent(id)}/rotate`, {}),
  deleteToken: (id: string) => request<AccessToken[]>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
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