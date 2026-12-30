import { tr } from '../i18n'
// About 页（DESIGN §6 三卡）：This Mac / 服务与访问 / 采集器诊断。
import { useEffect, useState, type CSSProperties } from 'react'
import { api } from '../api'
import { coresSummary } from '../cores'
import { useStore } from '../store'

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="copy-row">
      <input readOnly value={value} onFocus={(e) => e.target.select()} />
      <button onClick={async (e) => {
        // 经局域网访问是明文 HTTP，不是安全上下文，navigator.clipboard 不存在——退回选中 + execCommand
        let ok = false
        try { await navigator.clipboard.writeText(value); ok = true } catch {
          const input = e.currentTarget.parentElement?.querySelector('input')
          if (input) {
            input.focus()
            input.setSelectionRange(0, value.length)
            try { ok = document.execCommand('copy') } catch { /* 留给用户手动复制已选中的文本 */ }
          }
        }
        if (!ok) return
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}>{copied ? tr('Copied ✓', '已复制 ✓') : tr('Copy', '复制')}</button>
    </div>
  )
}

function Toggle({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)} aria-pressed={on} disabled={disabled}>
      <span className="knob" />
    </button>
  )
}

// 页面是否从这台 Mac 本机打开（否则是经局域网访问的另一台设备）
const IS_LOCAL = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(window.location.hostname)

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

  // --lan 启动参数只对本次进程生效，开关关不掉它
  const lanByFlag = !!cfg?.lan_enabled && cfg.lan_persisted === false
  const setLan = (on: boolean) => {
    // 从另一台设备关掉局域网访问 = 把自己踢下线，只能回到 Mac 上重新打开
    if (!on && !IS_LOCAL && !window.confirm(tr(
      'This device is connected over the local network. Turning this off disconnects it, and it can only be turned back on from the Mac itself. Continue?',
      '当前设备正通过局域网访问。关闭后本设备会立即断开，且只能回到这台 Mac 上重新打开。确定关闭？',
    ))) return
    patch({ lan_enabled: on })
  }

  const uptime = d ? (() => {
    const s = d.uptime_s
    const days = Math.floor(s / 86400)
    const h = Math.floor((s % 86400) / 3600)
    const m = Math.floor((s % 3600) / 60)
    return days > 0 ? tr(`${days}d ${h}h`, `${days} 天 ${h} 小时`) : tr(`${h}h ${m}m`, `${h} 小时 ${m} 分`)
  })() : '—'

  return (
    <div className="about-grid">
      {/* 本机配置 */}
      <div className="about-card">
        <h3>{tr('This Mac', '本机配置')}</h3>
        <div className="kv"><span className="k">{tr('Name', '名称')}</span><span className="v">{d?.computer_name || d?.model || '—'}</span></div>
        {d?.product_name && <div className="kv"><span className="k">{tr('Model', '机型')}</span><span className="v">{d.product_name}</span></div>}
        <div className="kv"><span className="k">{tr('Chip', '芯片')}</span><span className="v">{d?.chip ?? '—'}</span></div>
        <div className="kv"><span className="k">{tr('Model identifier', '机型标识')}</span><span className="v">{d?.model ?? '—'}</span></div>
        <div className="kv"><span className="k">{tr('Cores', '核心')}</span><span className="v">{coresSummary(d)}</span></div>
        <div className="kv"><span className="k">{tr('Unified memory', '统一内存')}</span><span className="v">{d ? `${d.ram_gb.toFixed(0)} GB` : '—'}</span></div>
        <div className="kv">
          <span className="k">{tr('Storage', '存储')}</span>
          <span className="v">{d && d.storage_total_gb ? `${d.storage_total_gb.toFixed(0)} GB (${(d.storage_free_gb ?? 0).toFixed(0)} GB ${tr('free', '可用')})` : '—'}</span>
        </div>
        <div className="kv"><span className="k">{tr('Display', '显示器')}</span><span className="v">{d && d.display_w ? `${d.display_w} × ${d.display_h ?? '?'}` : '—'}</span></div>
        <div className="kv"><span className="k">{tr('System', '系统')}</span><span className="v">{d ? `${d.os}${d.os_build ? ` (${d.os_build})` : ''}` : '—'}</span></div>
        <div className="kv"><span className="k">{tr('Serial number', '序列号')}</span><span className="v">{d?.serial || '—'}</span></div>
        <div className="kv"><span className="k">{tr('Uptime', '运行时间')}</span><span className="v">{uptime}</span></div>
        <div className="kv"><span className="k">{tr('Refresh rate', '刷新率')}</span><span className="v">{d?.refresh_hz ? `${d.refresh_hz.toFixed(0)} Hz` : '—'}</span></div>
        <div className="kv"><span className="k">FileVault</span><span className="v">{d?.filevault || '—'}</span></div>
        <div className="kv"><span className="k">Time Machine</span><span className="v" title={d?.tm_latest ?? tr('Full Disk Access required', '需要 Full Disk Access')}>{d?.tm_latest ? d.tm_latest.split('/').slice(-2).join('/') : tr('— (Full Disk Access required)', '—（需 Full Disk Access）')}</span></div>
        <div className="kv"><span className="k">{tr('USB devices', 'USB 设备')}</span><span className="v">{d?.usb_devices?.length ? d.usb_devices.join(tr(', ', '、')) : '—'}</span></div>
      </div>

      {/* 服务与访问 */}
      <div className="about-card">
        <h3>{tr('Service and access', '服务与访问')}</h3>
        <div className="kv">
          <span className="k">{tr('Status', '状态')}</span>
          <span className="v"><span className="status-dot ok" />{tr('Running', '运行中')}{busy && ' …'}</span>
        </div>
        <div className="kv">
          <span className="k">{tr('Data retention', '日志保留时长')}</span>
          <span className="v">
            {/* 补15：最大记录天数，过期采样删除；默认 7 天 */}
            <input
              type="number" min={1} value={retDays ?? ''} style={inputStyle}
              onChange={(e) => setRetDays(e.target.value === '' ? null : parseInt(e.target.value, 10))}
              onBlur={() => { if (retDays != null && retDays >= 1 && retDays !== (cfg?.log_retention_days ?? 7)) patch({ log_retention_days: retDays }) }}
            /> {tr('days (older samples are deleted automatically)', '天（更久的采样自动删除）')}
          </span>
        </div>
        {/* 局域网开关（2026-12-29 恢复）：补28 用户要删的是菜单栏托盘里的那两项，About 里的是误删。
            开机自启仍只走命令行。 */}
        <div className="switch-row">
          <span>{tr('Allow access from the local network', '允许局域网访问')}</span>
          <Toggle on={cfg?.lan_enabled ?? false} disabled={!cfg || busy || lanByFlag} onChange={setLan} />
        </div>
        {cfg?.lan_enabled && (
          <div className="hint switch-hint">
            {lanByFlag
              ? tr('Turned on by the --lan flag for this run. Restart without the flag to turn it off.', '本次由 --lan 启动参数打开；去掉该参数重启后关闭。')
              : tr('Devices on this network can open the address below with the token. The connection is not encrypted, so only use it on a network you trust.', '同一网络内的设备可凭下方地址和 token 访问。连接未加密，请只在可信网络中开启。')}
          </div>
        )}
        <div className="switch-row">
          <span>{tr('Show time controls in the toolbar', '顶栏时间控件（预设 + 自定义区间）')}</span>
          <Toggle on={cfg?.toolbar_time_controls ?? false} onChange={(v) => patch({ toolbar_time_controls: v })} />
        </div>
        <div className="switch-row">
          <span>{tr('Show CPU and memory in the menu bar', '菜单栏托盘读数（CPU / MEM 文字）')}</span>
          <Toggle on={cfg?.tray_readout ?? false} onChange={(v) => patch({ tray_readout: v })} />
        </div>
        <div className="switch-row">
          <span>{tr('Show a status panel when the menu bar icon is clicked', '点菜单栏图标时显示状态面板（所有卡片排成一列）')}</span>
          <Toggle on={cfg?.tray_popover ?? false} onChange={(v) => patch({ tray_popover: v })} />
        </div>
        <div className="kv">
          <span className="k">{tr('Port', '端口')}</span>
          <span className="v">
            <input
              type="number" defaultValue={cfg?.port ?? 8787} style={{ width: 80, background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, padding: '3px 6px' }}
              onBlur={(e) => { const p = parseInt(e.target.value); if (p > 0 && p !== cfg?.port) patch({ port: p }) }}
            />
          </span>
        </div>
        <div style={{ marginTop: 10 }}>
          <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>{tr('LAN address', 'LAN 地址')}{cfg?.lan_enabled ? '' : tr(' (local only)', '（未暴露，仅本机）')}</div>
          <CopyField value={cfg?.lan_url ?? `http://127.0.0.1:${cfg?.port ?? 8787}`} />
        </div>
        <div style={{ marginTop: 8 }}>
          <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>Token{cfg?.lan_enabled ? tr(' (required for remote access)', '（远程访问需要）') : ''}</div>
          <CopyField value={cfg?.token ?? ''} />
        </div>
        {cfg?.lan_enabled && cfg.mdns_name && (
          <div style={{ marginTop: 8 }}>
            <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>mDNS</div>
            <CopyField value={cfg.mdns_name} />
          </div>
        )}
        <div className="hint">{tr('For remote access, append ?token=… to the URL or use the Authorization: Bearer header.', '远程访问时，请在地址后加 ?token=… 或使用 Authorization: Bearer 请求头。')}</div>
      </div>

      {/* 采集器诊断 */}
      <div className="about-card" style={{ gridColumn: '1 / -1' }}>
        <h3>{tr('Collector diagnostics', '采集器诊断')}</h3>
        <div className="diag-grid">
          {collectors.map((c) => (
            <div className="diag-row" key={c.name}>
              <span className={`status-dot ${c.status === 'ok' ? 'ok' : c.status === 'degraded' ? 'warn' : 'missing'}`} />
              <span className="dname">{c.name}</span>
              <span className="ddetail">{c.detail}</span>
              {c.name.startsWith('power') && c.status !== 'ok' && (
                <button className="link-btn" onClick={() => { api.powerSudo(true).catch(() => {}) }}>{tr('Grant access', '授予权限')}</button>
              )}
            </div>
          ))}
        </div>
        <div className="kv" style={{ marginTop: 10 }}>
          <span className="k">{tr('vitalsd resource usage', 'vitalsd 自身占用')}</span>
          <span className="v">{self ? `CPU ${self.cpu_pct.toFixed(1)}% · RSS ${self.rss_mb.toFixed(0)} MB` : '—'}</span>
        </div>
        <div className="kv">
          <span className="k">{tr('Privileged helper', '特权助手（root daemon）')}</span>
          <span className="v">
            {/* 补22：功耗/频率/GPU/ANE + SMC 风扇深度指标，装完零弹窗 */}
            {helper == null ? '—' : helper.installed ? (helper.socket ? tr('Running · no prompts', '运行中 · 零弹窗') : tr('Installed · socket unavailable', '已安装 · socket 未起')) : tr('Not installed', '未安装')}
            {/* 已安装也给按钮：升级 Vitals 后需要重装助手换成新二进制（脚本会 kickstart 重启它） */}
            {helper != null && (
              <button className="link-btn" style={{ marginLeft: 8 }} disabled={busy} onClick={async () => {
                setBusy(true)
                try { await api.helperInstall() } catch { /* 弹窗取消 */ }
                setBusy(false)
                api.helperStatus().then(setHelper).catch(() => {})
              }}>{helper.installed ? tr('Reinstall', '重新安装') : tr('Install', '安装')}</button>
            )}
          </span>
        </div>
        <div className="kv">
          <span className="k">{tr('Version', '版本')}</span>
          <span className="v">Vitals 0.5.0 · build {config?.build ?? 'dev'} · vitalsd</span>
        </div>
      </div>

      {/* 自定义序列卡（R2.3 元功能） */}
      <div className="about-card" style={{ gridColumn: '1 / -1' }}>
        <h3>{tr('Custom metric cards', '自定义序列卡')}</h3>
        <div className="hint" style={{ marginBottom: 8 }}>{tr('Select metrics to add cards with current readings and history.', '勾选后在主界面网格追加迷你卡（实时值 + sparkline）。')}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {CUSTOM_SERIES_OPTIONS.map((s) => {
            const on = (config?.custom_series ?? []).includes(s)
            // 本机没有的硬件不列出来（与主界面不显示风扇卡 / 电池卡一致）
            if (snapshot && s.startsWith('fan.') && snapshot.fans.length === 0) return null
            if (snapshot && s.startsWith('batt.') && snapshot.battery == null) return null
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
      </div>
    </div>
  )
}