// About 页（DESIGN §6 三卡）：This Mac / 服务与访问 / 采集器诊断。
import { useEffect, useState } from 'react'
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

export function About() {
  const { snapshot, config, setConfig } = useStore()
  const [busy, setBusy] = useState(false)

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
      </div>

      {/* 服务与访问 */}
      <div className="about-card">
        <h3>服务与访问</h3>
        <div className="kv">
          <span className="k">状态</span>
          <span className="v"><span className="status-dot ok" />运行中{busy && ' …'}</span>
        </div>
        <div className="switch-row">
          <span>开机自启（LaunchAgent）</span>
          <Toggle on={cfg?.autostart ?? false} onChange={(v) => patch({ autostart: v })} />
        </div>
        <div className="switch-row">
          <span>暴露到局域网</span>
          <Toggle on={cfg?.lan_enabled ?? false} onChange={(v) => patch({ lan_enabled: v })} />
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
          <span className="k">版本</span>
          <span className="v">Vitals 0.4.0 · build {config?.build ?? 'dev'} · vitalsd (macOS 27 降级模式：SMC/IOReport 值 API 缺失，见 IMPLEMENTATION_PUZZLE)</span>
        </div>
      </div>
    </div>
  )
}