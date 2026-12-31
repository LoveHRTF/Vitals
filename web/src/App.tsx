import { tr } from './i18n'
import React, { useEffect, useLayoutEffect, useState } from 'react'
import { api, setToken, setUnauthorizedHandler, token } from './api'
import { About } from './components/About'
import { ExpandedView } from './components/ExpandedChart'
import { Login } from './components/Login'
import { Monitor } from './components/Monitor'
import { TopBar } from './components/TopBar'
import { IN_APP, IS_COMPACT, IS_GAUGE, IS_PANEL, panelAction } from './panel'
import { GAUGE_CAN_RETURN, leaveGauge } from './gauge'
import { ExpandIcon } from './components/icons'
import { useStore } from './store'
import { applyScheme, applyTheme, storedScheme, storedTheme } from './theme'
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

// 菜单栏面板：一列卡片 + 底部的“打开 / 退出”。卡片只读——点击、拖拽都在这里拦掉。
function Panel() {
  const snapshot = useStore((s) => s.snapshot)
  const stop = (e: React.SyntheticEvent) => { e.stopPropagation(); e.preventDefault() }
  const cpu = snapshot?.cpu?.util
  const mem = snapshot?.mem
  return (<>
    <div className="panel-head">
      <span className="brand">Vitals<span className="dot">.</span></span>
      <span className="panel-summary">
        {cpu != null && `CPU ${(cpu * 100).toFixed(0)}%`}
        {mem?.used_gb != null && ` · ${tr('MEM', '内存')} ${mem.used_gb.toFixed(1)} GB`}
      </span>
    </div>
    <div className="main" onClickCapture={stop} onMouseDownCapture={(e) => e.stopPropagation()}>
      <Monitor />
    </div>
    <div className="panel-foot">
      <button className="chip" onClick={() => panelAction('gauge')}>{tr('Floating window', '悬浮窗')}</button>
      <button className="chip" onClick={() => panelAction('open')}>{tr('Open Vitals', '打开 Vitals')}</button>
      <button className="chip" onClick={() => panelAction('quit')}>{tr('Quit', '退出')}</button>
    </div>
  </>)
}

// 悬浮窗：一列图，一直在最前面。顶上一行是名字、CPU / 内存一句话，和“回到完整界面”。卡片同样只读。
function Gauge() {
  const snapshot = useStore((s) => s.snapshot)
  const stop = (e: React.SyntheticEvent) => { e.stopPropagation(); e.preventDefault() }
  const cpu = snapshot?.cpu?.util
  const mem = snapshot?.mem
  // App 里窗口高度跟着内容走：卡片排好、或者卡片数变了，把内容高度报给原生一侧（它按屏幕高度收一收）。
  // 用户自己把窗口拖高拖矮不会触发——单列、定高的卡片，内容高度不随窗口变。
  useEffect(() => {
    if (!IN_APP) return
    let sent = 0
    let timer = 0
    const report = () => {
      const head = document.querySelector<HTMLElement>('.gauge-head')
      const main = document.querySelector<HTMLElement>('.app.gauge .main')
      const grid = main?.querySelector<HTMLElement>('.grid')
      if (!head || !main || !grid || grid.offsetHeight < 60) return
      const style = getComputedStyle(main)
      const height = Math.ceil(head.offsetHeight + grid.offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom))
      if (Math.abs(height - sent) < 2) return
      sent = height
      panelAction(`size/${height}`)
    }
    const observer = new ResizeObserver(() => { clearTimeout(timer); timer = window.setTimeout(report, 250) })
    const grid = document.querySelector('.app.gauge .grid')
    if (grid) observer.observe(grid)
    return () => { clearTimeout(timer); observer.disconnect() }
  }, [])
  return (<>
    <div className="panel-head gauge-head">
      <span className="brand">Vitals<span className="dot">.</span></span>
      <span className="panel-summary">
        {cpu != null && `CPU ${(cpu * 100).toFixed(0)}%`}
        {mem?.used_gb != null && ` · ${tr('MEM', '内存')} ${mem.used_gb.toFixed(1)} GB`}
      </span>
      {GAUGE_CAN_RETURN && (
        <button className="icon-btn gauge-full" title={tr('Full window', '完整界面')} aria-label={tr('Full window', '完整界面')} onClick={leaveGauge}>
          <ExpandIcon />
        </button>
      )}
    </div>
    <div className="main" onClickCapture={stop} onMouseDownCapture={(e) => e.stopPropagation()}>
      <Monitor />
    </div>
  </>)
}

export default function App() {
  const { view, setSnapshot, setConfig, config, auth, authInfo, setAuth } = useStore()

  // 先问服务端“我登录了吗”。本机（loopback）永远是；别的设备要有 token，没有就停在登录页。
  // 没登录时不取数据、不连数据流——以前是照常加载，结果是一屏没有数据的空卡片，也没地方输入 token。
  useEffect(() => {
    api.auth()
      .then((info) => {
        const hadToken = !info.ok && !!token()
        if (!info.ok) setToken(null)
        setAuth(info.ok ? 'ok' : 'login', info, hadToken ? 'revoked' : null)
      })
      .catch(() => setAuth('unreachable'))
    // 用着用着被拒：token 在 Mac 上被删掉或轮换了
    setUnauthorizedHandler(() => {
      if (useStore.getState().auth !== 'ok') return
      setToken(null)
      setAuth('login', undefined, 'revoked')
    })
    return () => setUnauthorizedHandler(null)
  }, [setAuth])

  const language = config?.language ?? authInfo?.language ?? 'en'
  useEffect(() => { document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en' }, [language])

  // 界面风格：配置到手前沿用上次的；系统深浅色切换时一并重画。
  // 图表（canvas / uPlot）的颜色是画的时候读的，所以换风格时整棵树重新挂载。
  const [theme, setTheme] = useState(storedTheme)
  // 明暗模式：设置里的 color_scheme（auto = 跟随系统）决定 <html data-scheme>；配置到手前沿用上次的
  const schemeSetting = config?.color_scheme ?? authInfo?.color_scheme ?? storedScheme()
  const [scheme, setScheme] = useState(() => applyScheme(storedScheme()))
  const themeSetting = config?.theme ?? authInfo?.theme
  useLayoutEffect(() => {
    if (themeSetting) setTheme(applyTheme(themeSetting))
  }, [themeSetting])
  useLayoutEffect(() => { setScheme(applyScheme(schemeSetting)) }, [schemeSetting])
  useEffect(() => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setScheme(applyScheme(schemeSetting))
    dark.addEventListener('change', onChange)
    return () => dark.removeEventListener('change', onChange)
  }, [schemeSetting])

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
      if (st.wsConnected || st.auth !== 'ok') { discSince = null; return }
      if (discSince == null) { discSince = Date.now(); return }
      if (Date.now() - discSince < 15000) return
      try {
        // 用带 token 的那套请求：远程设备上不带 token 的探活永远是 401
        const alive = await api.snapshot().then(() => true, () => false)
        if (alive) {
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

  // 首屏：snapshot + config；WS 启动（登录之后）
  useEffect(() => {
    if (auth !== 'ok') return
    // 配置：首屏取一次；之后每秒的快照带着配置版本号，和手里的对不上就重新取。
    // 原生菜单切换后发的 vitals-config 事件只是让它快一步——事件丢了、那一次请求失败了、
    // 或者是局域网里另一台设备上的网页，都靠版本号在一两秒内跟上。
    let fetching = false
    const refreshConfig = () => {
      if (fetching) return
      fetching = true
      api.config().then(setConfig).catch(() => {}).finally(() => { fetching = false })
    }
    const onSnapshot = (snap: Parameters<typeof setSnapshot>[0]) => {
      setSnapshot(snap)
      const have = useStore.getState().config
      if (snap?.config_rev != null && (!have || have.rev !== snap.config_rev)) refreshConfig()
    }
    api.snapshot().then(onSnapshot).catch(() => {})
    refreshConfig()
    window.addEventListener('vitals-config', refreshConfig)
    startWs()
    const iv = setInterval(() => {
      api.snapshot().then(onSnapshot).catch(() => {})
    }, 1000)
    return () => { clearInterval(iv); stopWs(); window.removeEventListener('vitals-config', refreshConfig) }
  }, [setSnapshot, setConfig, auth])

  // 主界面和设置页共用一个滚动区：换页时回到顶部，不带着上一页滚到一半的位置
  useEffect(() => { document.querySelector('.app > .main')?.scrollTo(0, 0) }, [view])

  return (
    <AppErrorBoundary>
    <div className={`app${IS_COMPACT ? ' panel' : ''}${IS_GAUGE ? ' gauge' : ''}`} key={`${theme}-${scheme}`}>
      {auth !== 'ok' ? <Login /> : IS_PANEL ? <Panel /> : IS_GAUGE ? <Gauge /> : (<>
        <TopBar />
        <div className="main">
          {view === 'monitor' && <Monitor />}
          {view === 'about' && <About />}
        </div>
        <ExpandedView />
      </>)}
    </div>
    </AppErrorBoundary>
  )
}