import { tr } from '../i18n'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { currentRange, useStore } from '../store'
import { PRESETS } from '../types'
import { GaugeIcon, InfoIcon, SettingsIcon } from './icons'
import { CAN_EDIT } from '../appKey'
import { openGauge } from '../gauge'

function toLocalInput(ts: number): string {
  const d = new Date(ts * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function TopBar() {
  const view = useStore(s => s.view)
  const timeMode = useStore(s => s.timeMode)
  const { setView, setTimeMode } = useStore.getState()
  const showTime = view === 'monitor'
  const settingsLabel = CAN_EDIT ? tr('Settings', '设置') : tr('Info', '信息')

  // Themes whose top bar floats over the content (frosted, glass) offset the content by the bar's real height
  const barRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const publish = () => document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [])

  const range = currentRange(timeMode)
  // One state drives the Custom button's highlight, the visibility of the inputs and their focus
  const custom = timeMode.kind === 'custom'
  const fromRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (custom && showTime) fromRef.current?.focus({ preventScroll: true }) }, [custom, showTime])
  return (
    <div className="topbar" ref={barRef}>
      <span className="brand">Vitals<span className="dot">.</span></span>

      {showTime && (<>
      <div className="time-presets">
        {PRESETS.map((p) => (
          <button
            key={p.seconds}
            className={timeMode.kind === 'preset' && timeMode.seconds === p.seconds ? 'active' : ''}
            onClick={() => setTimeMode({ kind: 'preset', ...p })}
          >
            {p.label}
          </button>
        ))}
        <button
          className={custom ? 'active' : ''}
          aria-pressed={custom}
          onClick={() => { if (custom) fromRef.current?.focus(); else setTimeMode({ kind: 'custom', from: range.from, to: range.to }) }}
        >
          {tr('Custom', '自定义')}
        </button>
      </div>

      {custom && (
        <span className="custom-range">
          <input
            ref={fromRef}
            type="datetime-local"
            aria-label={tr('From', '开始时间')}
            value={toLocalInput(range.from)}
            onChange={(e) => {
              const from = Math.floor(new Date(e.target.value).getTime() / 1000)
              const to = range.to
              if (!isNaN(from)) setTimeMode({ kind: 'custom', from, to })
            }}
          />
          <span style={{ color: 'var(--text2)' }}>→</span>
          <input
            type="datetime-local"
            aria-label={tr('To', '结束时间')}
            value={toLocalInput(range.to)}
            onChange={(e) => {
              const to = Math.floor(new Date(e.target.value).getTime() / 1000)
              const from = range.from
              if (!isNaN(to)) setTimeMode({ kind: 'custom', from, to })
            }}
          />
        </span>
      )}
      </>)}

      <span className="spacer" />

      <button className="icon-btn gauge-btn" title={tr('Floating window', '悬浮窗')} aria-label={tr('Floating window', '悬浮窗')} onClick={() => { void openGauge() }}>
        <GaugeIcon />
      </button>
      <button
        className={`icon-btn ${CAN_EDIT ? 'settings-btn' : 'info-btn'} ${view === 'about' ? 'active' : ''}`}
        title={settingsLabel}
        aria-label={settingsLabel}
        onClick={() => setView(view === 'about' ? 'monitor' : 'about')}
      >
        {CAN_EDIT ? <SettingsIcon /> : <InfoIcon />}
      </button>
    </div>
  )
}