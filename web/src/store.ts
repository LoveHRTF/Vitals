// zustand 单 store：时间范围是唯一的全局状态（DESIGN §6"与实时态的关系"）
import { PRESETS } from './types'
import { create } from 'zustand'
import type { Annotation, ConfigResponse, Frame, Snapshot, TimeMode } from './types'
import type { AuthInfo } from './api'


interface VitalsStore {
  view: 'monitor' | 'about'
  timeMode: TimeMode
  frame: Frame | null
  snapshot: Snapshot | null  // 首屏/轮询快照
  config: ConfigResponse | null
  annotations: Annotation[]
  expanded: string | null    // 展开的卡片 id
  wsConnected: boolean
  /** 登录状态：checking 还在问 · ok 可以用 · login 要输入 token · unreachable 连不上服务 */
  auth: 'checking' | 'ok' | 'login' | 'unreachable'
  /** 服务端对“我登录了吗”的回答（登录前界面的风格、语言也从这里来） */
  authInfo: AuthInfo | null
  /** 登录页上要说的话：token 失效了之类 */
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
  // 回包可能乱序（连点两次菜单、轮询和事件各取一次）：版本号比手里旧的丢掉，
  // 否则界面会被旧配置改回去——菜单里勾的是新风格，页面却还是旧的
  setConfig: (config) => set((state) => (
    config && state.config && (config.rev ?? 0) < (state.config.rev ?? 0) ? state : { config }
  )),
  setAnnotations: (annotations) => set({ annotations }),
  setExpanded: (expanded) => set({ expanded }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setAuth: (auth, info, note = null) => set((state) => ({ auth, authInfo: info === undefined ? state.authInfo : info, authNote: note })),
}))

// 当前时间范围（秒级 unix）
export function currentRange(mode: TimeMode): { from: number; to: number } {
  const now = Math.floor(Date.now() / 1000)
  if (mode.kind === 'preset') return { from: now - mode.seconds, to: now }
  return { from: mode.from, to: mode.to }
}