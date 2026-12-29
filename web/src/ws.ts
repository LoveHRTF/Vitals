// WS 客户端：/api/v1/stream 1Hz 帧。断线指数退避重连。
import { wsUrl } from './api'
import { useStore } from './store'
import type { Frame } from './types'

let streamWs: WebSocket | null = null
let streamRetry = 0
let closed = false

function connectStream() {
  if (closed) return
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

export function startWs() {
  closed = false
  connectStream()
}

export function stopWs() {
  closed = true
  streamWs?.close()
  streamWs = null
}