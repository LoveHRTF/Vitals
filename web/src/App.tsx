import React, { useEffect } from 'react'
import { api } from './api'
import { About } from './components/About'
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

  // 首屏：snapshot + config；WS 启动
  useEffect(() => {
    api.snapshot().then(setSnapshot).catch(() => {})
    api.config().then(setConfig).catch(() => {})
    startWs()
    // live 模式下 snapshot 轮询兜底（WS 断连时数据仍更新）
    const iv = setInterval(() => {
      if (useStore.getState().timeMode.kind === 'live') {
        api.snapshot().then(setSnapshot).catch(() => {})
      }
    }, 10000)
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