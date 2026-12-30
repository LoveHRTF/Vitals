import { tr } from '../i18n'
import { useState } from 'react'
import { currentRange, useStore } from '../store'
import { PRESETS } from '../types'
import { IconGear } from './icons'

function toLocalInput(ts: number): string {
  const d = new Date(ts * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function TopBar() {
  const { view, setView, timeMode, setTimeMode, config } = useStore()
  const [showCustom, setShowCustom] = useState(false)
  const showTime = view === 'monitor' && (config?.toolbar_time_controls ?? false)

  const range = currentRange(timeMode)
  return (
    <div className="topbar">
      <span className="brand">Vitals<span className="dot">.</span></span>

      {showTime && (<>
      <div className="time-presets">
        {PRESETS.map((p) => (
          <button
            key={p.seconds}
            className={timeMode.kind === 'preset' && timeMode.seconds === p.seconds ? 'active' : ''}
            onClick={() => { setShowCustom(false); setTimeMode({ kind: 'preset', ...p }) }}
          >
            {p.label}
          </button>
        ))}
        <button
          className={timeMode.kind === 'custom' ? 'active' : ''}
          onClick={() => setShowCustom((v) => !v)}
        >
          {tr('Custom', '自定义')}
        </button>
      </div>

      {showCustom && (
        <span className="custom-range">
          <input
            type="datetime-local"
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

      <button className={`icon-btn ${view === 'about' ? 'active' : ''}`} title={tr('About', '关于')} onClick={() => setView(view === 'about' ? 'monitor' : 'about')}>
        <IconGear />
      </button>
    </div>
  )
}