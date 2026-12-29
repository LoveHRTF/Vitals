// About 页（DESIGN §6 三卡）：This Mac / 服务与访问 / 采集器诊断。
import { useEffect, useState, type CSSProperties } from 'react'
import { api } from '../api'
import { useStore } from '../store'

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="copy-row">
      <input readOnly value={value} onFocus={(e) => e.target.select()} />
      <button onClick={async () => {
        try { await navigator.clipboard.writeText(value) } catch { /* fallback */ }
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}>{copied ? '已复制 ✓' : '复制'}</button>
    </div>
  )
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)} aria-pressed={on}>
      <span className="knob" />
    </button>
  )
}

const inputStyle: CSSProperties = {
  width: 90, background: 'var(--bg)', border: '1px solid var(--border)',
  color: 'var(--text)', borderRadius: 6, padding: '3px 6px',
}

// 自定义序列卡可选序列（R2.3 元功能 series picker）
const CUSTOM_SERIES_OPTIONS = [
  'cpu.util', 'cpu.load1', 'cpu.load5', 'cpu.load15', 'cpu.freq_p_mhz', 'cpu.freq_e_mhz',
  'cpu.temp_c', 'cpu.package_w', 'gpu.util', 'gpu.power_w', 'ane.power_w',
  'mem.used_gb', 'mem.app_gb', 'mem.wired_gb', 'mem.compressed_gb', 'mem.cache_gb', 'mem.swap_gb',
  'mem.pagein_ps', 'mem.pageout_ps', 'disk.read_mbs', 'disk.write_mbs',
  'net.rx_mbs', 'net.tx_mbs', 'batt.pct', 'batt.health_pct', 'fan.rpm', 'ssd.temp_c', 'thermal',
]

export function About() {
  const { snapshot, config, setConfig, setView } = useStore()
  const [busy, setBusy] = useState(false)
  // 阈值/通知渠道本地编辑态（onBlur/保存才 patch）
  const [tempTh, setTempTh] = useState<number | null>(null)
  const [pkgTh, setPkgTh] = useState<number | null>(null)
  const [webhook, setWebhook] = useState('')
  const [bark, setBark] = useState('')
  const [ntfy, setNtfy] = useState('')
  // 日志保留天数（补15：默认 7 天，过期采样删除）
  const [retDays, setRetDays] = useState<number | null>(null)
  // 补22：特权助手状态
  const [helper, setHelper] = useState<{ installed: boolean; socket: boolean } | null>(null)
  useEffect(() => {
    const load = () => api.helperStatus().then(setHelper).catch(() => {})
    load()
    const iv = setInterval(load, 10000)
    return () => clearInterval(iv)
  }, [])
  useEffect(() => {
    if (config) setRetDays(config.log_retention_days ?? 7)
  }, [config?.log_retention_days])
  useEffect(() => {
    if (config) {
      setTempTh(config.thresholds.temp_c)
      setPkgTh(config.thresholds.package_w)
      setWebhook(config.notify?.webhook ?? '')
      setBark(config.notify?.bark ?? '')
      setNtfy(config.notify?.ntfy ?? '')
    }
  }, [config?.thresholds.temp_c, config?.thresholds.package_w, config?.notify?.webhook, config?.notify?.bark, config?.notify?.ntfy])

  // config 轮询（LAN 状态等）
  useEffect(() => {
    const load = () => api.config().then(setConfig).catch(() => {})
    load()
    const iv = setInterval(load, 5000)
    return () => clearInterval(iv)
  }, [setConfig])

  const d = snapshot?.device
  const self = snapshot?.selfmon
  const collectors = snapshot?.collectors ?? []
  const cfg = config

  const patch = async (p: Record<string, unknown>) => {
    setBusy(true)
    try {
      const c = await api.setConfig(p)
      setConfig(c)
    } finally { setBusy(false) }
  }

  const uptime = d ? (() => {
    const s = d.uptime_s
    const days = Math.floor(s / 86400)
    const h = Math.floor((s % 86400) / 3600)
    const m = Math.floor((s % 3600) / 60)
    return days > 0 ? `${days} 天 ${h} 小时` : `${h} 小时 ${m} 分`
  })() : '—'

  return (
    <div className="about-grid">
      {/* 本机配置 */}
      <div className="about-card">
        <h3>本机配置</h3>
        <div className="kv"><span className="k">名称</span><span className="v">{d?.computer_name || d?.model || '—'}</span></div>
        <div className="kv"><span className="k">芯片</span><span className="v">{d?.chip ?? '—'}</span></div>
        <div className="kv"><span className="k">机型标识</span><span className="v">{d?.model ?? '—'}</span></div>
        <div className="kv"><span className="k">核心</span><span className="v">{d ? `${d.cores.p} P + ${d.cores.e} E（共 ${d.cores.p + d.cores.e}）` : '—'}</span></div>
        <div className="kv"><span className="k">统一内存</span><span className="v">{d ? `${d.ram_gb.toFixed(0)} GB` : '—'}</span></div>
        <div className="kv">
          <span className="k">存储</span>
          <span className="v">{d && d.storage_total_gb ? `${d.storage_total_gb.toFixed(0)} GB（可用 ${(d.storage_free_gb ?? 0).toFixed(0)} GB）` : '—'}</span>
        </div>
        <div className="kv"><span className="k">显示器</span><span className="v">{d && d.display_w ? `${d.display_w} × ${d.display_h ?? '?'}` : '—'}</span></div>
        <div className="kv"><span className="k">系统</span><span className="v">{d ? `${d.os}${d.os_build ? `（${d.os_build}）` : ''}` : '—'}</span></div>
        <div className="kv"><span className="k">序列号</span><span className="v">{d?.serial || '—'}</span></div>
        <div className="kv"><span className="k">运行时间</span><span className="v">{uptime}</span></div>
        <div className="kv"><span className="k">刷新率</span><span className="v">{d?.refresh_hz ? `${d.refresh_hz.toFixed(0)} Hz` : '—'}</span></div>
        <div className="kv"><span className="k">FileVault</span><span className="v">{d?.filevault || '—'}</span></div>
        <div className="kv"><span className="k">Time Machine</span><span className="v" title={d?.tm_latest ?? '需要 Full Disk Access'}>{d?.tm_latest ? d.tm_latest.split('/').slice(-2).join('/') : '—（需 Full Disk Access）'}</span></div>
        <div className="kv"><span className="k">USB 设备</span><span className="v">{d?.usb_devices?.length ? d.usb_devices.join('、') : '—'}</span></div>
      </div>

      {/* 告警与通知（R2.1 功能 #1 阈值编辑 / R2.3 功能 #6 渠道 / 追加 C 静默） */}
      <div className="about-card">
        <h3>告警与通知</h3>
        <div className="kv">
          <span className="k">CPU 温度阈值</span>
          <span className="v">
            <input
              type="number" value={tempTh ?? ''} style={inputStyle}
              onChange={(e) => setTempTh(e.target.value === '' ? null : parseFloat(e.target.value))}
              onBlur={() => { if (tempTh != null && tempTh !== cfg?.thresholds.temp_c) patch({ thresholds: { ...(cfg?.thresholds ?? { temp_c: 95, package_w: 150 }), temp_c: tempTh } }) }}
            /> °C（warn = 阈值 − 10）
          </span>
        </div>
        <div className="kv">
          <span className="k">package 功耗阈值</span>
          <span className="v">
            <input
              type="number" value={pkgTh ?? ''} style={inputStyle}
              onChange={(e) => setPkgTh(e.target.value === '' ? null : parseFloat(e.target.value))}
              onBlur={() => { if (pkgTh != null && pkgTh !== cfg?.thresholds.package_w) patch({ thresholds: { ...(cfg?.thresholds ?? { temp_c: 95, package_w: 150 }), package_w: pkgTh } }) }}
            /> W（warn = 0.8×）
          </span>
        </div>
        <div className="kv">
          <span className="k">Webhook</span>
          <span className="v"><input value={webhook} placeholder="https://…" style={{ ...inputStyle, width: 220 }} onChange={(e) => setWebhook(e.target.value)} onBlur={() => webhook !== (cfg?.notify?.webhook ?? '') && patch({ notify: { webhook, bark: bark || '', ntfy: ntfy || '' } })} /></span>
        </div>
        <div className="kv">
          <span className="k">Bark</span>
          <span className="v"><input value={bark} placeholder="https://api.day.app/<key>" style={{ ...inputStyle, width: 220 }} onChange={(e) => setBark(e.target.value)} onBlur={() => bark !== (cfg?.notify?.bark ?? '') && patch({ notify: { webhook: webhook || '', bark, ntfy: ntfy || '' } })} /></span>
        </div>
        <div className="kv">
          <span className="k">ntfy topic</span>
          <span className="v"><input value={ntfy} placeholder="ntfy.sh/<topic>" style={{ ...inputStyle, width: 220 }} onChange={(e) => setNtfy(e.target.value)} onBlur={() => ntfy !== (cfg?.notify?.ntfy ?? '') && patch({ notify: { webhook: webhook || '', bark: bark || '', ntfy } })} /></span>
        </div>
        <div className="switch-row">
          <span>告警静默{cfg?.alert_silence_until && cfg.alert_silence_until * 1000 > Date.now() ? `（至 ${new Date(cfg.alert_silence_until * 1000).toLocaleTimeString()}）` : ''}</span>
          <button
            className="link-btn"
            onClick={() => {
              const silenced = (cfg?.alert_silence_until ?? 0) * 1000 > Date.now()
              patch({ alert_silence_until: silenced ? 0 : Math.floor(Date.now() / 1000) + 3600 })
            }}
          >
            {(cfg?.alert_silence_until ?? 0) * 1000 > Date.now() ? '取消静默' : '静默 1 小时'}
          </button>
        </div>
        <div className="hint">渠道留空 = 只用 macOS 原生通知。静默期间仍写注释/广播，只是不弹通知。</div>
      </div>

      {/* 服务与访问 */}
      <div className="about-card">
        <h3>服务与访问</h3>
        <div className="kv">
          <span className="k">状态</span>
          <span className="v"><span className="status-dot ok" />运行中{busy && ' …'}</span>
        </div>
        <div className="kv">
          <span className="k">日志保留时长</span>
          <span className="v">
            {/* 补15：最大记录天数，过期采样删除；默认 7 天 */}
            <input
              type="number" min={1} value={retDays ?? ''} style={inputStyle}
              onChange={(e) => setRetDays(e.target.value === '' ? null : parseInt(e.target.value, 10))}
              onBlur={() => { if (retDays != null && retDays >= 1 && retDays !== (cfg?.log_retention_days ?? 7)) patch({ log_retention_days: retDays }) }}
            /> 天（更久的采样自动删除）
          </span>
        </div>
        <div className="switch-row">
          <span>开机自启（LaunchAgent）</span>
          <Toggle on={cfg?.autostart ?? false} onChange={(v) => patch({ autostart: v })} />
        </div>
        <div className="switch-row">
          <span>暴露到局域网</span>
          <Toggle on={cfg?.lan_enabled ?? false} onChange={(v) => patch({ lan_enabled: v })} />
        </div>
        <div className="switch-row">
          <span>顶栏时间控件（Live 徽章 + 预设 + 自定义区间）</span>
          <Toggle on={cfg?.toolbar_time_controls ?? false} onChange={(v) => patch({ toolbar_time_controls: v })} />
        </div>
        <div className="switch-row">
          <span>菜单栏托盘读数（CPU / MEM 文字）</span>
          <Toggle on={cfg?.tray_readout ?? false} onChange={(v) => patch({ tray_readout: v })} />
        </div>
        <div className="kv">
          <span className="k">端口</span>
          <span className="v">
            <input
              type="number" defaultValue={cfg?.port ?? 8787} style={{ width: 80, background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, padding: '3px 6px' }}
              onBlur={(e) => { const p = parseInt(e.target.value); if (p > 0 && p !== cfg?.port) patch({ port: p }) }}
            />
          </span>
        </div>
        <div style={{ marginTop: 10 }}>
          <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>LAN 地址{cfg?.lan_enabled ? '' : '（未暴露，仅本机）'}</div>
          <CopyField value={cfg?.lan_url ?? `http://127.0.0.1:${cfg?.port ?? 8787}`} />
        </div>
        <div style={{ marginTop: 8 }}>
          <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>Token{cfg?.lan_enabled ? '（远程访问需要）' : ''}</div>
          <CopyField value={cfg?.token ?? ''} />
        </div>
        {cfg?.lan_enabled && cfg.mdns_name && (
          <div style={{ marginTop: 8 }}>
            <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>mDNS</div>
            <CopyField value={cfg.mdns_name} />
          </div>
        )}
        <div className="hint">远程访问：地址后加 ?token=… 或 Authorization: Bearer。纯信任局域网可把 token 置空。</div>
      </div>

      {/* 采集器诊断 */}
      <div className="about-card" style={{ gridColumn: '1 / -1' }}>
        <h3>采集器诊断</h3>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 24px' }}>
          {collectors.map((c) => (
            <div className="diag-row" key={c.name}>
              <span className={`status-dot ${c.status === 'ok' ? 'ok' : c.status === 'degraded' ? 'warn' : 'missing'}`} />
              <span className="dname">{c.name}</span>
              <span className="ddetail">{c.detail}</span>
              {c.name.startsWith('power') && c.status !== 'ok' && (
                <button className="link-btn" onClick={() => { api.powerSudo(true).catch(() => {}) }}>授予权限</button>
              )}
            </div>
          ))}
        </div>
        <div className="kv" style={{ marginTop: 10 }}>
          <span className="k">vitalsd 自身占用</span>
          <span className="v">{self ? `CPU ${self.cpu_pct.toFixed(1)}% · RSS ${self.rss_mb.toFixed(0)} MB` : '—'}</span>
        </div>
        <div className="kv">
          <span className="k">特权助手（root daemon）</span>
          <span className="v">
            {/* 补22：功耗/频率/GPU/ANE + SMC 风扇深度指标，装完零弹窗 */}
            {helper == null ? '—' : helper.installed ? (helper.socket ? '运行中 · 零弹窗' : '已安装 · socket 未起') : '未安装'}
            {!helper?.installed && (
              <button className="link-btn" style={{ marginLeft: 8 }} disabled={busy} onClick={async () => {
                setBusy(true)
                try { await api.helperInstall() } catch { /* 弹窗取消 */ }
                setBusy(false)
                api.helperStatus().then(setHelper).catch(() => {})
              }}>安装</button>
            )}
          </span>
        </div>
        <div className="kv">
          <span className="k">版本</span>
          <span className="v">Vitals 0.5.0 · build {config?.build ?? 'dev'} · vitalsd</span>
        </div>
      </div>

      {/* 自定义序列卡（R2.3 元功能） */}
      <div className="about-card" style={{ gridColumn: '1 / -1' }}>
        <h3>自定义序列卡</h3>
        <div className="hint" style={{ marginBottom: 8 }}>勾选后在主界面网格追加迷你卡（实时值 + sparkline）。</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {CUSTOM_SERIES_OPTIONS.map((s) => {
            const on = (config?.custom_series ?? []).includes(s)
            return (
              <button
                key={s}
                className={`chip ${on ? 'on' : ''}`}
                onClick={() => {
                  const cur = config?.custom_series ?? []
                  const next = on ? cur.filter((x) => x !== s) : [...cur, s]
                  patch({ custom_series: next })
                }}
              >
                {s}
              </button>
            )
          })}
        </div>
        <div style={{ marginTop: 10 }}>
          <button className="link-btn" onClick={() => setView('events')}>事件列表（注释 + 告警）→</button>
        </div>
      </div>
    </div>
  )
}