// zustand 单 store：时间范围是唯一的全局状态（DESIGN §6"与实时态的关系"）
import { create } from 'zustand'
import type { AlertEvent, Annotation, ConfigResponse, Frame, Snapshot, TimeMode } from './types'

const RING_CAP = 300

interface VitalsStore {
  view: 'monitor' | 'about' | 'hub' | 'events'
  timeMode: TimeMode
  frames: Frame[]            // live ring（客户端侧，300 帧 = 5min）
  snapshot: Snapshot | null  // 首屏/轮询快照
  config: ConfigResponse | null
  alerts: AlertEvent[]
  annotations: Annotation[]
  hosts: { host_id: string; name: string; last_seen: number }[]
  host: string | null        // hub 模式选中 host（模板变量）
  expanded: string | null    // 展开的卡片 id
  wsConnected: boolean

  setView: (v: VitalsStore['view']) => void
  setTimeMode: (m: TimeMode) => void
  goLive: () => void
  pushFrame: (f: Frame) => void
  setSnapshot: (s: Snapshot | null) => void
  setConfig: (c: ConfigResponse | null) => void
  pushAlert: (a: AlertEvent) => void
  setAnnotations: (a: Annotation[]) => void
  setHosts: (h: VitalsStore['hosts']) => void
  setHost: (h: string | null) => void
  setExpanded: (id: string | null) => void
  setWsConnected: (b: boolean) => void
}

export const useStore = create<VitalsStore>((set) => ({
  view: 'monitor',
  timeMode: { kind: 'live' },
  frames: [],
  snapshot: null,
  config: null,
  alerts: [],
  annotations: [],
  hosts: [],
  host: null,
  expanded: null,
  wsConnected: false,

  setView: (view) => set({ view }),
  setTimeMode: (timeMode) => set({ timeMode }),
  // 回 Live 时关掉展开 modal：否则 live 的 from/to 每秒重算 → uPlot 重建 → setScale 把模式抢回 custom
  goLive: () => set({ timeMode: { kind: 'live' }, expanded: null }),
  pushFrame: (f) =>
    set((s) => {
      const frames = s.frames.length >= RING_CAP ? [...s.frames.slice(1), f] : [...s.frames, f]
      return { frames }
    }),
  setSnapshot: (snapshot) => set({ snapshot }),
  setConfig: (config) => set({ config }),
  pushAlert: (a) =>
    set((s) => ({ alerts: [...s.alerts.slice(-49), a] })),
  setAnnotations: (annotations) => set({ annotations }),
  setHosts: (hosts) => set({ hosts }),
  setHost: (host) => set({ host }),
  setExpanded: (expanded) => set({ expanded }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
}))

// 当前时间范围（秒级 unix）；live 模式返回 null
export function currentRange(mode: TimeMode): { from: number; to: number } | null {
  const now = Math.floor(Date.now() / 1000)
  if (mode.kind === 'live') return null
  if (mode.kind === 'preset') return { from: now - mode.seconds, to: now }
  return { from: mode.from, to: mode.to }
}