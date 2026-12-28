// WS 客户端：/api/v1/stream 1Hz 帧 + /api/v1/alerts/stream 告警事件。断线指数退避重连。
import { wsUrl } from './api'
import { useStore } from './store'
import type { AlertEvent, Frame } from './types'

let streamWs: WebSocket | null = null
let alertsWs: WebSocket | null = null
let streamRetry = 0
let alertsRetry = 0
let closed = false

function connectStream() {
  if (closed) return
  const st = useStore.getState()
  try {
    streamWs = new WebSocket(wsUrl('/api/v1/stream'))
  } catch {
    scheduleStream()
    return
  }
  streamWs.onopen = () => {
    streamRetry = 0
    useStore.getState().setWsConnected(true)
  }
  streamWs.onmessage = (ev) => {
    try {
      const f = JSON.parse(ev.data) as Frame
      useStore.getState().pushFrame(f)
    } catch { /* ignore malformed */ }
  }
  streamWs.onclose = () => {
    useStore.getState().setWsConnected(false)
    scheduleStream()
  }
  streamWs.onerror = () => streamWs?.close()
}

function scheduleStream() {
  const delay = Math.min(30000, 1000 * 2 ** streamRetry++)
  setTimeout(connectStream, delay)
}

function connectAlerts() {
  if (closed) return
  try {
    alertsWs = new WebSocket(wsUrl('/api/v1/alerts/stream'))
  } catch {
    scheduleAlerts()
    return
  }
  alertsWs.onopen = () => { alertsRetry = 0 }
  alertsWs.onmessage = (ev) => {
    try {
      const a = JSON.parse(ev.data) as AlertEvent
      useStore.getState().pushAlert(a)
    } catch { /* ignore */ }
  }
  alertsWs.onclose = () => scheduleAlerts()
  alertsWs.onerror = () => alertsWs?.close()
}

function scheduleAlerts() {
  const delay = Math.min(30000, 1000 * 2 ** alertsRetry++)
  setTimeout(connectAlerts, delay)
}

export function startWs() {
  closed = false
  connectStream()
  connectAlerts()
}

export function stopWs() {
  closed = true
  streamWs?.close()
  alertsWs?.close()
  streamWs = null
  alertsWs = null
}