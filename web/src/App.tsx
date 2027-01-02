import { tr, locale } from './i18n'
import React, { useEffect, useLayoutEffect, useState } from 'react'
import { api, setToken, setUnauthorizedHandler, token } from './api'
import { lazy, Suspense } from 'react'
import { prepareSleep, restoreDashboard, restoreScroll } from './hibernate'
import { Login } from './components/Login'
import { Monitor } from './components/Monitor'
import { TopBar } from './components/TopBar'
import { IN_APP, IS_COMPACT, IS_GAUGE, IS_PANEL, panelAction } from './panel'
import { leaveGauge } from './gauge'
import { HelperPrompt } from './components/HelperPrompt'
import { ExpandIcon } from './components/icons'
import { sampleInterval, useStore } from './store'
import { applyScheme, loadTheme, storedScheme, storedTheme } from './theme'
import { usePageShown } from './visible'
import { startWs, stopWs } from './ws'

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

// Menu bar panel. The cards are read-only: clicks and drags are stopped here.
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
      <button className="chip" onClick={() => panelAction('open')}>{tr('Open Vitals', '打开 Vitals')}</button>
      <button className="chip" onClick={() => panelAction('quit')}>{tr('Quit', '退出')}</button>
    </div>
  </>)
}

// Floating window. The cards are read-only, as in the panel.
function Gauge() {
  const snapshot = useStore((s) => s.snapshot)
  const stop = (e: React.SyntheticEvent) => { e.stopPropagation(); e.preventDefault() }
  // The head names the Mac on show. CPU and memory are already the first cards below it.
  const machine = snapshot?.device?.computer_name?.trim() || snapshot?.device?.product_name?.trim() || ''
  // In the app the window height follows the content: when the grid changes height, report the
  // content height to the native side, which clamps it to the screen. A manual window resize does
  // not trigger this, because one column of fixed-height cards keeps its height.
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
      <span className="gauge-name">{machine}</span>
      <button className="icon-btn gauge-full" title={tr('Full window', '完整界面')} aria-label={tr('Full window', '完整界面')} onClick={leaveGauge}>
        <ExpandIcon />
      </button>
    </div>
    <div className="main" onClickCapture={stop} onMouseDownCapture={(e) => e.stopPropagation()}>
      <Monitor />
    </div>
  </>)
}

const About = lazy(() => import('./components/About').then(m => ({ default: m.About })))
const ExpandedView = lazy(() => import('./components/ExpandedChart').then(m => ({ default: m.ExpandedView })))
const initialTop = restoreDashboard()

export default function App() {
  const view = useStore(s => s.view)
  const expanded = useStore(s => s.expanded)
  const config = useStore(s => s.config)
  const auth = useStore(s => s.auth)
  const authInfo = useStore(s => s.authInfo)
  const ready = useStore(s => !!s.snapshot && !!s.config)
  const { setSnapshot, setConfig, setAuth } = useStore.getState()
  const name = useStore(s => !IN_APP && s.auth === 'ok' ? s.snapshot?.device.computer_name?.trim() : '')
  const model = useStore(s => {
    const device = !IN_APP && s.auth === 'ok' ? s.snapshot?.device : undefined
    return device?.product_name?.trim() || (device?.model !== 'Unknown' ? device?.model : '')
  })
  useEffect(() => {
    if (IN_APP) return
    // The floating window is titled by the Mac it shows: device name and model.
    const title = [IS_GAUGE ? '' : 'Vitals', name, model !== name ? model : ''].filter(Boolean).join(' · ') || 'Vitals'
    document.title = title
    // In Picture-in-Picture the page is a frame; the window title belongs to the parent document.
    if (IS_GAUGE && window.parent !== window) {
      try { window.parent.document.title = title } catch { /* not our parent */ }
    }
  }, [name, model])

  // Ask the server whether we are signed in. Loopback always is; other devices need a token.
  // Until then, fetch no data and open no stream: the login page is shown instead.
  useEffect(() => {
    api.auth()
      .then((info) => {
        const hadToken = !info.ok && !!token()
        if (!info.ok) setToken(null)
        setAuth(info.ok ? 'ok' : 'login', info, hadToken ? 'revoked' : null)
      })
      .catch(() => setAuth('unreachable'))
    // A 401 while signed in: the token was deleted or rotated on the Mac
    setUnauthorizedHandler(() => {
      if (useStore.getState().auth !== 'ok') return
      setToken(null)
      setAuth('login', undefined, 'revoked')
    })
    return () => setUnauthorizedHandler(null)
  }, [setAuth])

  const language = config?.language ?? authInfo?.language ?? 'en'
  useEffect(() => { document.documentElement.lang = language === 'en' ? 'en' : locale(language) }, [language])

  // Until the config arrives, use the theme and scheme stored last time.
  // Charts (canvas / uPlot) read their colors when they draw, so a theme or scheme change
  // remounts the whole tree (the key on .app).
  const [theme, setTheme] = useState(storedTheme)
  // color_scheme (auto = follow the system) sets <html data-scheme>
  const schemeSetting = config?.color_scheme ?? authInfo?.color_scheme ?? storedScheme()
  const [scheme, setScheme] = useState(() => applyScheme(storedScheme()))
  const themeSetting = config?.theme ?? authInfo?.theme
  useLayoutEffect(() => {
    if (!themeSetting) return
    let current = true
    loadTheme(themeSetting).then((applied) => { if (current) setTheme(applied) })
    return () => { current = false }
  }, [themeSetting])
  useLayoutEffect(() => { setScheme(applyScheme(schemeSetting)) }, [schemeSetting])
  useEffect(() => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setScheme(applyScheme(schemeSetting))
    dark.addEventListener('change', onChange)
    return () => dark.removeEventListener('change', onChange)
  }, [schemeSetting])

  // Send JS errors to the server log, and watch for a dead WebSocket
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
    // WebSocket down for more than 15 s while the server still answers: reload, at most 3 times in 10 minutes
    let discSince: number | null = null
    const wd = setInterval(async () => {
      const st = useStore.getState()
      if (st.wsConnected || st.auth !== 'ok' || document.hidden) { discSince = null; return }
      if (discSince == null) { discSince = Date.now(); return }
      if (Date.now() - discSince < 15000) return
      try {
        // Probe with an authenticated request: without the token a remote device always gets 401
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
      } catch { /* the server is down: a reload would not help */ }
    }, 5000)
    return () => { clearInterval(wd); window.removeEventListener('error', onErr); window.removeEventListener('unhandledrejection', onRej); }
  }, [])

  // A hidden page opens no stream and draws nothing; it starts again from a fresh snapshot when shown.
  // It still follows the settings (the native menu's event, and a slow poll), so that it is shown with the
  // right theme, language and cards.
  const shown = usePageShown()
  useEffect(() => {
    if (auth !== 'ok' || shown) return
    const refresh = () => { api.config().then(setConfig).catch(() => {}) }
    window.addEventListener('vitals-config', refresh)
    const timer = setInterval(refresh, 5000)
    return () => { clearInterval(timer); window.removeEventListener('vitals-config', refresh) }
  }, [auth, shown, setConfig])
  useEffect(() => {
    if (auth !== 'ok' || !shown) return
    // The config is fetched once, then again whenever the rev in the live snapshot differs from ours.
    // The native menu's vitals-config event only makes this faster: the rev check also covers a lost
    // event, a failed request, and pages open on other devices.
    let fetching = false
    const refreshConfig = () => {
      if (fetching) return
      fetching = true
      api.config().then(setConfig).catch(() => {}).finally(() => { fetching = false })
    }
    let stopped = false
    let lastStream = -Infinity
    let polling = false
    const onSnapshot = (snap: Parameters<typeof setSnapshot>[0]) => {
      if (stopped || !snap) return
      const state = useStore.getState()
      if (state.snapshot?.ts_ms !== snap.ts_ms) setSnapshot(snap)
      if (snap.config_rev != null && state.config?.rev !== snap.config_rev) refreshConfig()
    }
    // One update per sample. HTTP bootstraps the page and takes over on a
    // disconnected or stalled socket. A late HTTP reply cannot roll back a frame.
    const poll = async () => {
      const started = performance.now()
      if (polling || (useStore.getState().wsConnected && started - lastStream < sampleInterval() * 1000 + 1500)) return
      polling = true
      try {
        const snap = await api.snapshot()
        if (lastStream < started) onSnapshot(snap)
      } catch { /* retry on the next tick */ }
      finally { polling = false }
    }
    void poll()
    refreshConfig()
    window.addEventListener('vitals-config', refreshConfig)
    startWs(snap => {
      lastStream = performance.now()
      onSnapshot(snap)
    })
    let timer = setInterval(poll, sampleInterval() * 1000)
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.config?.sample_interval_s === prev.config?.sample_interval_s) return
      clearInterval(timer)
      timer = setInterval(poll, sampleInterval() * 1000)
    })
    return () => {
      stopped = true
      clearInterval(timer)
      unsubscribe()
      stopWs()
      window.removeEventListener('vitals-config', refreshConfig)
    }
  }, [setSnapshot, setConfig, auth, shown])

  useEffect(() => {
    if (!IN_APP || IS_COMPACT) return
    window.addEventListener('vitals-sleep', prepareSleep)
    return () => window.removeEventListener('vitals-sleep', prepareSleep)
  }, [])
  const pendingTop = React.useRef(initialTop)
  // The monitor and settings views share one scroll container: start each view at the top
  useEffect(() => {
    if (!ready || !pendingTop.current) return
    const top = pendingTop.current
    pendingTop.current = 0
    return restoreScroll(top)
  }, [ready, view])
  useLayoutEffect(() => {
    document.querySelector('.app > .main')?.scrollTo(0, 0)
  }, [view])

  return (
    <AppErrorBoundary>
    <div className={`app${IS_COMPACT ? ' panel' : ''}${IS_GAUGE ? ' gauge' : ''}`} key={`${theme}-${scheme}`}>
      {auth !== 'ok' ? <Login /> : IS_PANEL ? <Panel /> : IS_GAUGE ? <Gauge /> : (<>
        <TopBar />
        <HelperPrompt />
        <div className="main">
          {view === 'monitor' && <Monitor />}
          {view === 'about' && <Suspense fallback={null}><About /></Suspense>}
        </div>
        {expanded && <Suspense fallback={null}><ExpandedView /></Suspense>}
      </>)}
    </div>
    </AppErrorBoundary>
  )
}
