import { tr } from './i18n'
import React, { useEffect } from 'react'
import { api } from './api'
import { About } from './components/About'
import { ExpandedView } from './components/ExpandedChart'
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
          <h2>{tr('Something went wrong', '界面出了点问题')}</h2>
          <p className="error-msg">{String(this.state.error.message ?? this.state.error)}</p>
          <button onClick={() => window.location.reload()}>{tr('Reload', '重新加载')}</button>
        </div>
      )
    }
    return this.props.children
  }
}

export default function App() {
  const { view, setSnapshot, setConfig, config } = useStore()

  const language = config?.language ?? 'en'
  useEffect(() => { document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en' }, [language])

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
    const refreshConfig = () => api.config().then(setConfig).catch(() => {})
    refreshConfig()
    window.addEventListener('vitals-language', refreshConfig)
    startWs()
    const iv = setInterval(() => {
      api.snapshot().then(setSnapshot).catch(() => {})
    }, 1000)
    return () => { clearInterval(iv); stopWs(); window.removeEventListener('vitals-language', refreshConfig) }
  }, [setSnapshot, setConfig])

  return (
    <AppErrorBoundary>
    <div className="app">
      <TopBar />
      <div className="main">
        {view === 'monitor' && <Monitor />}
        {view === 'about' && <About />}
      </div>
      <ExpandedView />
    </div>
    </AppErrorBoundary>
  )
}