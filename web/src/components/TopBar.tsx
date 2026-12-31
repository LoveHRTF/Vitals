import { tr } from '../i18n'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { currentRange, useStore } from '../store'
import { PRESETS } from '../types'
import { GaugeIcon, SettingsIcon } from './icons'
import { openGauge } from '../gauge'

function toLocalInput(ts: number): string {
  const d = new Date(ts * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function TopBar() {
  const { view, setView, timeMode, setTimeMode } = useStore()
  const showTime = view === 'monitor'

  // 顶栏浮在内容上方的风格（毛玻璃、液态玻璃）要按顶栏实际高度给内容留位置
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
  // “自定义”选中 = 时间范围是自定义的：按钮高亮、输入框出现并拿到焦点，三者是同一个状态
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

      {/* 悬浮窗：只放几张图的小窗，一直在最前面（设置 → 卡片 → 悬浮窗 里选放哪些） */}
      <button className="icon-btn gauge-btn" title={tr('Floating window (always on top)', '悬浮窗（始终在最前面）')} aria-label={tr('Floating window', '悬浮窗')} onClick={() => { void openGauge() }}>
        <GaugeIcon />
      </button>
      <button className={`icon-btn ${view === 'about' ? 'active' : ''}`} title={tr('About', '关于')} onClick={() => setView(view === 'about' ? 'monitor' : 'about')}>
        <SettingsIcon />
      </button>
    </div>
  )
}