import React, { useEffect } from 'react'
import { api } from './api'
import { About } from './components/About'
import { Events } from './components/Events'
import { ExpandedView } from './components/ExpandedChart'
import { HubView } from './components/HubView'
import { Monitor } from './components/Monitor'
import { TopBar } from './components/TopBar'
import { useStore } from './store'
import { startWs, stopWs } from './ws'

// 崩溃兜底：React 树任何未捕获渲染错误 → 恢复界面而非白屏
class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Vitals UI crash:', error, info.componentStack)
    api.clientLog({ kind: 'react-boundary', message: String(error?.message ?? error), stack: String(info.componentStack ?? '').slice(0, 2000) })
  }
  render() {
    if (this.state.error) {
      return (
        <div className="error-screen">
          <h2>界面出了点问题</h2>
          <p className="error-msg">{String(this.state.error.message ?? this.state.error)}</p>
          <button onClick={() => window.location.reload()}>重新加载</button>
        </div>
      )
    }
    return this.props.children
  }
}

export default function App() {
  const { view, setSnapshot, setConfig, alerts } = useStore()

  // JS 错误遥测（白屏排查）+ WS 断连 watchdog
  useEffect(() => {
    let lastLog = 0
    const logErr = (kind: string, msg: string, stack?: string) => {
      const now = Date.now()
      if (now - lastLog < 2000) return
      lastLog = now
      api.clientLog({ kind, message: String(msg).slice(0, 500), stack: String(stack ?? '').slice(0, 2000), ua: navigator.userAgent.slice(0, 120), href: location.href })
    }
    const onErr = (e: ErrorEvent) => logErr('window.error', e.message, e.error?.stack)
    const onRej = (e: PromiseRejectionEvent) => logErr('unhandledrejection', e.reason?.message ?? e.reason, e.reason?.stack)
    window.addEventListener('error', onErr)
    window.addEventListener('unhandledrejection', onRej)
    // watchdog：WS 断 >15s → 探活；服务活着但 WS 死 → 自动刷新（10 分钟内最多 3 次）
    let discSince: number | null = null
    const wd = setInterval(async () => {
      const st = useStore.getState()
      if (st.wsConnected) { discSince = null; return }
      if (discSince == null) { discSince = Date.now(); return }
      if (Date.now() - discSince < 15000) return
      try {
        const r = await fetch('/api/v1/snapshot')
        if (r.ok) {
          const key = 'vitals.reloads'
          let rec: { n: number; t: number } = { n: 0, t: Date.now() }
          try { rec = JSON.parse(sessionStorage.getItem(key) || '{}') } catch { /* ignore */ }
          if (Date.now() - rec.t > 600000) rec = { n: 0, t: Date.now() }
          if (rec.n < 3) {
            sessionStorage.setItem(key, JSON.stringify({ n: rec.n + 1, t: rec.t }))
            api.clientLog({ kind: 'watchdog-reload', message: 'ws disconnected >15s but server alive' })
            location.reload()
          }
        }
      } catch { /* 服务真死了，刷了也没用 */ }
    }, 5000)
    return () => { clearInterval(wd); window.removeEventListener('error', onErr); window.removeEventListener('unhandledrejection', onRej); }
  }, [])

  // 首屏：snapshot + config；WS 启动
  useEffect(() => {
    api.snapshot().then(setSnapshot).catch(() => {})
    api.config().then(setConfig).catch(() => {})
    startWs()
    // snapshot 1s 轮询（所有模式）：WS 帧是 live 主路径，但 snapshot 还喂 memTotal/pressure/
    // battery/fan 这些不走 lv 的字段；且 hist 模式下 WS 帧停更时它也是兜底。之前只在 live 轮询
    // → 切到 hist 后 snapshot 冻住。
    const iv = setInterval(() => {
      api.snapshot().then(setSnapshot).catch(() => {})
    }, 1000)
    return () => { clearInterval(iv); stopWs() }
  }, [setSnapshot, setConfig])

  // 最新告警 toast（3 条内）
  const recentAlerts = alerts.slice(-3)

  return (
    <AppErrorBoundary>
    <div className="app">
      <TopBar />
      <div className="main">
        {view === 'monitor' && <Monitor />}
        {view === 'about' && <About />}
        {view === 'hub' && <HubView />}
        {view === 'events' && <Events />}
      </div>
      <ExpandedView />
      <div className="toast-zone">
        {recentAlerts.map((a, i) => (
          <div className="toast" key={`${a.ts}-${i}`}>
            <div className="toast-title">Vitals 告警</div>
            <div>{a.message}</div>
          </div>
        ))}
      </div>
    </div>
    </AppErrorBoundary>
  )
}