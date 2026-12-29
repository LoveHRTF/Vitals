import { useState } from 'react'
import { currentRange, useStore } from '../store'
import { PRESETS } from '../types'
import { IconEvents, IconGear, IconHub } from './icons'

function toLocalInput(ts: number): string {
  const d = new Date(ts * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function TopBar() {
  const { view, setView, timeMode, setTimeMode, goLive, wsConnected, hosts, host, setHost, frames, config } = useStore()
  const [showCustom, setShowCustom] = useState(false)
  // 用户反馈 2026-12-28：顶栏默认只留图标（品牌+事件/hub/about），时间控件在设置里开
  const showTime = view === 'monitor' && (config?.toolbar_time_controls ?? false)

  const isLive = timeMode.kind === 'live'
  const range = currentRange(timeMode)
  // 最新帧的时钟时间——逐秒跳动即证明数据在实时流入（排查"完全不动"用）
  const lastFrameTs = frames.length ? frames[frames.length - 1].ts_ms : 0
  const lastFrameClock = lastFrameTs
    ? new Date(lastFrameTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : ''

  return (
    <div className="topbar">
      <span className="brand">Vitals<span className="dot">.</span></span>

      {/* 时间控制只在 Monitor 视图 + 设置开启时显示（About/Hub 用不到） */}
      {showTime && (<>
      <span
        className={`live-badge ${isLive && wsConnected ? '' : 'off'}`}
        onClick={() => { if (!isLive) goLive() }}
        title={isLive ? (wsConnected ? 'WS 实时推流中' : 'WS 断开，重连中…') : '点击进入 Live'}
      >
        <span className="pulse" />
        {isLive ? (wsConnected ? <>Live{lastFrameClock && <span className="badge-clock"> · {lastFrameClock}</span>}</> : 'Live…') : '历史'}
      </span>

      <div className="time-presets">
        <button className={isLive ? 'active live' : ''} onClick={goLive}>Live</button>
        {PRESETS.map((p) => (
          <button
            key={p.seconds}
            className={timeMode.kind === 'preset' && timeMode.seconds === p.seconds ? 'active' : ''}
            onClick={() => setTimeMode({ kind: 'preset', seconds: p.seconds, label: p.label })}
          >
            {p.label}
          </button>
        ))}
        <button
          className={timeMode.kind === 'custom' ? 'active' : ''}
          onClick={() => setShowCustom((v) => !v)}
        >
          自定义
        </button>
      </div>

      {showCustom && (
        <span className="custom-range">
          <input
            type="datetime-local"
            value={range ? toLocalInput(range.from) : ''}
            onChange={(e) => {
              const from = Math.floor(new Date(e.target.value).getTime() / 1000)
              const to = range ? range.to : from + 3600
              if (!isNaN(from)) setTimeMode({ kind: 'custom', from, to })
            }}
          />
          <span style={{ color: 'var(--text2)' }}>→</span>
          <input
            type="datetime-local"
            value={range ? toLocalInput(range.to) : ''}
            onChange={(e) => {
              const to = Math.floor(new Date(e.target.value).getTime() / 1000)
              const from = range ? range.from : to - 3600
              if (!isNaN(to)) setTimeMode({ kind: 'custom', from, to })
            }}
          />
        </span>
      )}
      </>)}

      <span className="spacer" />

      {hosts.length > 1 && (
        <select className="host-select" value={host ?? ''} onChange={(e) => setHost(e.target.value || null)}>
          <option value="">本机</option>
          {hosts.map((h) => (
            <option key={h.host_id} value={h.host_id}>{h.name}</option>
          ))}
        </select>
      )}
      <button className={`icon-btn ${view === 'events' ? 'active' : ''}`} title="事件列表" onClick={() => setView(view === 'events' ? 'monitor' : 'events')}>
        <IconEvents />
      </button>
      <button className={`icon-btn ${view === 'hub' ? 'active' : ''}`} title="多 Mac 总览" onClick={() => setView(view === 'hub' ? 'monitor' : 'hub')}>
        <IconHub />
      </button>
      <button className={`icon-btn ${view === 'about' ? 'active' : ''}`} title="About" onClick={() => setView(view === 'about' ? 'monitor' : 'about')}>
        <IconGear />
      </button>
    </div>
  )
}