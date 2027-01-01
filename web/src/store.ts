import { PRESETS } from './types'
import { create } from 'zustand'
import type { Annotation, ConfigResponse, Frame, Snapshot, TimeMode } from './types'
import type { AuthInfo } from './api'


interface VitalsStore {
  view: 'monitor' | 'about'
  timeMode: TimeMode
  frame: Frame | null
  snapshot: Snapshot | null  // from the first load and from polling
  config: ConfigResponse | null
  annotations: Annotation[]
  expanded: string | null    // id of the expanded card
  wsConnected: boolean
  /** checking: still asking the server · login: a token is needed · unreachable: the server does not answer */
  auth: 'checking' | 'ok' | 'login' | 'unreachable'
  /** The server's answer to "am I signed in?". Before login it also supplies the theme and language. */
  authInfo: AuthInfo | null
  /** Reason shown on the login page */
  authNote: 'revoked' | null

  setView: (v: VitalsStore['view']) => void
  setTimeMode: (m: TimeMode) => void
  pushFrame: (f: Frame) => void
  setSnapshot: (s: Snapshot | null) => void
  setConfig: (c: ConfigResponse | null) => void
  setAnnotations: (a: Annotation[]) => void
  setExpanded: (id: string | null) => void
  setWsConnected: (b: boolean) => void
  setAuth: (auth: VitalsStore['auth'], info?: AuthInfo | null, note?: VitalsStore['authNote']) => void
}

export const useStore = create<VitalsStore>((set) => ({
  view: 'monitor',
  timeMode: { kind: 'preset', ...PRESETS[0] },
  frame: null,
  snapshot: null,
  config: null,
  annotations: [],
  expanded: null,
  wsConnected: false,
  auth: 'checking',
  authInfo: null,
  authNote: null,

  setView: (view) => set({ view }),
  setTimeMode: (timeMode) => set({ timeMode }),
  pushFrame: (frame) => set({ frame }),
  setSnapshot: (snapshot) => set({ snapshot }),
  // Responses can arrive out of order (two quick menu clicks, a poll racing an event).
  // Drop a config with an older rev, or the page reverts to stale settings.
  setConfig: (config) => set((state) => (
    config && state.config && (config.rev ?? 0) < (state.config.rev ?? 0) ? state : { config }
  )),
  setAnnotations: (annotations) => set({ annotations }),
  setExpanded: (expanded) => set({ expanded }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setAuth: (auth, info, note = null) => set((state) => ({ auth, authInfo: info === undefined ? state.authInfo : info, authNote: note })),
}))

/** Seconds between two samples, as set on the Mac. */
export function sampleInterval(): number {
  return useStore.getState().config?.sample_interval_s || 1
}

// Unix seconds
export function currentRange(mode: TimeMode): { from: number; to: number } {
  const now = Math.floor(Date.now() / 1000)
  if (mode.kind === 'preset') return { from: now - mode.seconds, to: now }
  return { from: mode.from, to: mode.to }
}