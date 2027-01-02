import { wsUrl } from './api'
import { useStore } from './store'
import type { Snapshot } from './types'

let streamWs: WebSocket | null = null
let streamRetry = 0
let closed = false
let retryTimer: ReturnType<typeof setTimeout> | undefined

type Receive = (sample: Snapshot) => void

function connectStream(receive: Receive) {
  if (closed) return
  try {
    streamWs = new WebSocket(wsUrl('/api/v1/stream?live=1'))
  } catch {
    scheduleStream(receive)
    return
  }
  streamWs.onopen = () => {
    streamRetry = 0
    useStore.getState().setWsConnected(true)
  }
  streamWs.onmessage = (ev) => {
    try {
      const sample = JSON.parse(ev.data) as Snapshot
      if (sample.device && sample.ts_ms) receive(sample)
    } catch { /* ignore malformed */ }
  }
  streamWs.onclose = () => {
    useStore.getState().setWsConnected(false)
    scheduleStream(receive)
  }
  streamWs.onerror = () => streamWs?.close()
}

function scheduleStream(receive: Receive) {
  const delay = Math.min(30000, 1000 * 2 ** streamRetry++)
  retryTimer = setTimeout(() => connectStream(receive), delay)
}

export function startWs(receive: Receive) {
  closed = false
  connectStream(receive)
}

export function stopWs() {
  closed = true
  clearTimeout(retryTimer)
  if (streamWs) {
    // Detach first: the close handler would schedule a reconnect that outlives a quick stop and start
    streamWs.onopen = null
    streamWs.onmessage = null
    streamWs.onclose = null
    streamWs.onerror = null
    streamWs.close()
    useStore.getState().setWsConnected(false)
  }
  streamWs = null
}