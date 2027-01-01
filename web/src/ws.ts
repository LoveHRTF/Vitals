import { wsUrl } from './api'
import { useStore } from './store'
import type { Frame } from './types'

let streamWs: WebSocket | null = null
let streamRetry = 0
let closed = false
let retryTimer: ReturnType<typeof setTimeout> | undefined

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
  retryTimer = setTimeout(connectStream, delay)
}

export function startWs() {
  closed = false
  connectStream()
}

export function stopWs() {
  closed = true
  clearTimeout(retryTimer)
  if (streamWs) {
    // Detach first: the close handler would schedule a reconnect that outlives a quick stop and start
    streamWs.onclose = null
    streamWs.onerror = null
    streamWs.close()
    useStore.getState().setWsConnected(false)
  }
  streamWs = null
}