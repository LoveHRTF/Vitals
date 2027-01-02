import { version } from "../../package.json"
import { installHelper, useInstallation } from './HelperPrompt'
import { CardLists } from './CardLists'
import { coreCount, locale, tr } from '../i18n'
// Settings page. Toggle labels are nouns ("Local network access", "Menu bar panel"), not sentences.
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { api, setToken, token, type AccessToken } from '../api'
import { CAN_EDIT } from '../appKey'
import { everyWhileVisible } from '../visible'
import { IN_APP, panelAction } from '../panel'

const PROJECT_URL = 'https://github.com/LoveHRTF/Vitals'
import { coresSummary } from '../cores'
import { SERIES_GROUPS, seriesLabel, seriesOptions } from '../series'
import { useStore } from '../store'
import { systemScheme } from '../theme'
import type { Snapshot } from '../types'

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="copy-row">
      <input readOnly value={value} onFocus={(e) => e.target.select()} />
      <button onClick={async (e) => {
        // Over the LAN the page is plain HTTP, which is not a secure context, so navigator.clipboard
        // does not exist: fall back to select + execCommand
        let ok = false
        try { await navigator.clipboard.writeText(value); ok = true } catch {
          const input = e.currentTarget.parentElement?.querySelector('input')
          if (input) {
            input.focus()
            input.setSelectionRange(0, value.length)
            try { ok = document.execCommand('copy') } catch { /* the text stays selected for a manual copy */ }
          }
        }
        if (!ok) return
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}>{copied ? tr('Copied ✓', '已复制 ✓') : tr('Copy', '复制')}</button>
    </div>
  )
}

// Access tokens for other devices. Only this Mac can see and manage them.
function Tokens({ lanUrl, lanOn }: { lanUrl: string; lanOn: boolean }) {
  const [list, setList] = useState<AccessToken[] | null>(null)
  const [name, setName] = useState('')
  const [shown, setShown] = useState<Record<string, boolean>>({})
  // Delete takes two clicks: the first arms a confirmation, which resets after a few seconds
  const [armed, setArmed] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)
  useEffect(() => {
    const load = () => api.tokens().then(setList).catch(() => {})
    load()
    return everyWhileVisible(load, 5000)
  }, [])
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(null), 4000)
    return () => clearTimeout(t)
  }, [armed])

  const copy = async (key: string, text: string) => {
    try { await navigator.clipboard.writeText(text) } catch {
      const area = document.createElement('textarea')
      area.value = text
      document.body.appendChild(area)
      area.select()
      try { document.execCommand('copy') } catch { /* no other way to copy */ }
      area.remove()
    }
    setCopied(key)
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 1200)
  }
  const confirmThen = (key: string, run: () => Promise<AccessToken[]>) => () => {
    if (armed !== key) { setArmed(key); return }
    setArmed(null)
    run().then(setList).catch(() => {})
  }
  const create = (e: React.FormEvent) => {
    e.preventDefault()
    api.createToken(name.trim()).then((next) => {
      const made = next[next.length - 1]
      setList(next)
      setName('')
      if (made) { setFresh(made.id); setShown((s) => ({ ...s, [made.id]: true })) }
    }).catch(() => {})
  }
  const ago = (ts: number | null) => {
    if (!ts) return tr('not used since Vitals started', '本次启动后还没用过')
    const s = Math.max(0, Math.floor(Date.now() / 1000) - ts)
    if (s < 60) return tr('used just now', '刚刚用过')
    if (s < 3600) return tr('used {0} min ago', '{0} 分钟前用过', Math.floor(s / 60))
    if (s < 86400) return tr('used {0} h ago', '{0} 小时前用过', Math.floor(s / 3600))
    return tr('used {0} d ago', '{0} 天前用过', Math.floor(s / 86400))
  }
  const mask = (t: string) => `${t.slice(0, 4)}${'•'.repeat(18)}`

  return (
    <div className="tokens" data-section="tokens">
      <div className="chip-label">{tr('Access tokens', '访问 token')}</div>
      {list?.length === 0 && (
        <div className="hint token-empty">{tr('No tokens. Other devices cannot sign in until you generate one.', '没有 token。生成一个之后别的设备才能登录。')}</div>
      )}
      {list?.map((t) => (
        <div className={`token-row${fresh === t.id ? ' fresh' : ''}`} key={t.id} data-token-id={t.id}>
          <div className="token-head">
            <span className="token-name" title={t.name}>{t.name}</span>
            <span className="token-meta">{tr('created', '生成于')} {new Date(t.created * 1000).toLocaleDateString(locale())} · {ago(t.last_used)}</span>
          </div>
          <div className="copy-row">
            <input readOnly value={shown[t.id] ? t.token : mask(t.token)} data-token-value={shown[t.id] ? '' : undefined} onFocus={(e) => e.target.select()} />
            <button onClick={() => setShown((s) => ({ ...s, [t.id]: !s[t.id] }))}>{shown[t.id] ? tr('Hide', '隐藏') : tr('Show', '显示')}</button>
            <button onClick={() => copy(`t:${t.id}`, t.token)}>{copied === `t:${t.id}` ? tr('Copied ✓', '已复制 ✓') : tr('Copy', '复制')}</button>
          </div>
          <div className="token-actions">
            <button className="link-btn" disabled={!lanOn} title={lanOn ? '' : tr('Turn on local network access first', '先打开局域网访问')}
              onClick={() => copy(`l:${t.id}`, `${lanUrl}/?token=${encodeURIComponent(t.token)}`)}>
              {copied === `l:${t.id}` ? tr('Copied ✓', '已复制 ✓') : tr('Copy sign-in link', '复制登录链接')}
            </button>
            <button className={`link-btn danger${armed === `d:${t.id}` ? ' armed' : ''}`} data-action="delete" onClick={confirmThen(`d:${t.id}`, () => api.deleteToken(t.id))}>
              {armed === `d:${t.id}` ? tr('Delete now? Devices using it are signed out', '确认删除？用它的设备会被登出') : tr('Delete', '删除')}
            </button>
          </div>
        </div>
      ))}
      <form className="copy-row token-new" onSubmit={create}>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        <button type="submit">{tr('Generate token', '生成 token')}</button>
      </form>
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

// True when the page is open on the Mac itself; otherwise it is another device on the LAN
const IS_LOCAL = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(window.location.hostname)

const SAMPLE_INTERVALS = [1, 2, 5, 10]

const inputStyle: CSSProperties = {
  width: 90, background: 'var(--bg)', border: '1px solid var(--border)',
  color: 'var(--text)', borderRadius: 6, padding: '3px 6px',
}

// Themes with a single color scheme: the light / dark setting has no effect on them
const SINGLE_SCHEME = ['pink']

const onOff = (v: string | undefined) => (v === 'On' ? tr('On', '已开启') : v === 'Off' ? tr('Off', '已关闭') : '')

/** The serial number shows its first four characters until "Show" is clicked. */
function Serial({ value }: { value: string }) {
  const [shown, setShown] = useState(false)
  return (
    <span className="v" data-serial>
      <button className="link-btn" style={{ marginRight: 8 }} aria-pressed={shown} onClick={() => setShown(!shown)}>
        {shown ? tr('Hide', '隐藏') : tr('Show', '显示')}
      </button>
      {shown ? value : value.slice(0, 4) + '•'.repeat(Math.max(0, value.length - 4))}
    </span>
  )
}

/** Rows of "This Mac". A value that cannot be read gets no row; laptop-only rows (battery) and values fetched in the background appear when they arrive. */
function macRows(d: Snapshot['device'] | undefined, snapshot: Snapshot | null, uptime: string): [string, string][] {
  if (!d) return [[tr('Name', '名称'), '—']]
  const rows: [string, string | null | undefined | false][] = [
    [tr('Name', '名称'), d.computer_name || d.model],
    [tr('Model', '机型'), d.product_name],
    [tr('Model identifier', '机型标识'), d.model],
    [tr('Model number', '型号'), d.model_number],
    [tr('Serial number', '序列号'), d.serial || '—'],
    [tr('Chip', '芯片'), d.chip],
    [tr('CPU cores', 'CPU 核心'), coresSummary(d)],
    [tr('GPU', '图形处理器'), [d.gpu_cores ? coreCount(d.gpu_cores) : '', d.metal ?? ''].filter(Boolean).join(' · ')],
    [tr('Unified memory', '统一内存'), [`${d.ram_gb.toFixed(0)} GB`, d.memory_type ?? '', d.memory_vendor ?? ''].filter(Boolean).join(' · ')],
    [tr('Storage', '存储'), d.storage_total_gb ? `${d.storage_total_gb.toFixed(0)} GB (${(d.storage_free_gb ?? 0).toFixed(0)} GB ${tr('free', '可用')})` : '—'],
    [tr('Internal disk', '内置硬盘'), internalDisk(snapshot)],
    ...displayRows(d),
    [tr('System', '系统'), `${d.os}${d.os_build ? ` (${d.os_build})` : ''}`],
    [tr('Kernel', '内核'), d.kernel],
    [tr('Firmware', '固件'), d.firmware],
    [tr('Network name', '网络名称'), d.local_hostname],
    [tr('Started', '开机时间'), d.boot_ts ? new Date(d.boot_ts * 1000).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) : ''],
    [tr('Uptime', '运行时间'), uptime],
    ['FileVault', onOff(d.filevault) || '—'],
    [tr('System Integrity Protection', '系统完整性保护'), onOff(d.sip)],
    [tr('Activation Lock', '激活锁'), onOff(d.activation_lock)],
    ...batteryRows(snapshot),
  ]
  return rows.filter((r): r is [string, string] => !!r[1])
}

/** One row per display: name · native resolution · refresh rate. Until the background list arrives, the main display's resolution is used. */
function displayRows(d: Snapshot['device']): [string, string][] {
  const list = d.displays ?? []
  if (!list.length) {
    const size = d.display_w ? `${d.display_w} × ${d.display_h ?? '?'}` : '—'
    return [[tr('Display', '显示器'), [size, d.refresh_hz ? `${d.refresh_hz.toFixed(0)} Hz` : ''].filter(Boolean).join(' · ')]]
  }
  return list.map((x, i) => [
    list.length > 1 ? `${tr('Display', '显示器')} ${i + 1}` : tr('Display', '显示器'),
    [x.name, x.pixels, x.hz ? `${x.hz.toFixed(0)} Hz` : ''].filter(Boolean).join(' · '),
  ])
}

/** Model of the internal disk, from SMART. */
function internalDisk(snapshot: Snapshot | null): string {
  const internal = (snapshot?.disk.devices ?? []).find((x) => !x.external)
  const ssd = (snapshot?.ssds ?? []).find((x) => x.bsd === internal?.name) ?? null
  return ssd?.model ?? ''
}

function batteryRows(snapshot: Snapshot | null): [string, string][] {
  const b = snapshot?.battery
  if (!b || !b.present) return []
  const out: [string, string][] = []
  if (b.cycle_count != null) out.push([tr('Battery cycles', '电池循环次数'), String(b.cycle_count)])
  if (b.health_pct != null) out.push([tr('Battery health', '电池健康度'), `${b.health_pct.toFixed(0)}%`])
  return out
}

export function About() {
  const { snapshot, config, setConfig } = useStore()
  const [busy, setBusy] = useState(false)
  const [retDays, setRetDays] = useState<number | null>(null)
  const installing = useInstallation(s => s.phase === 'installing')
  const [helper, setHelper] = useState<{ installed: boolean; socket: boolean } | null>(null)
  useEffect(() => {
    const load = () => api.helperStatus().then(setHelper).catch(() => {})
    load()
    return everyWhileVisible(load, 10000)
  }, [installing])
  useEffect(() => {
    if (config) setRetDays(config.log_retention_days ?? 7)
  }, [config?.log_retention_days])
  useEffect(() => {
    const load = () => api.config().then(setConfig).catch(() => {})
    load()
    return everyWhileVisible(load, 5000)
  }, [setConfig])

  const d = snapshot?.device
  const fanKey = snapshot?.fans.map((f) => f.name).join(',') ?? ''
  const metricOptions = useMemo(() => seriesOptions(snapshot), [fanKey, snapshot?.battery == null, d?.core_types?.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const self = snapshot?.selfmon
  // The app's memory in one number: the process itself plus the WebKit helpers attributed to it.
  const selfMemMb = self && (self.footprint_mb != null || self.webkit_mb != null)
    ? (self.footprint_mb ?? 0) + (self.webkit_mb ?? 0)
    : null
  const collectors = snapshot?.collectors ?? []
  const cfg = config
  const scheme = cfg?.color_scheme ?? 'auto'
  const oneScheme = SINGLE_SCHEME.includes(cfg?.theme ?? '')
  const patch = async (p: Record<string, unknown>) => {
    setBusy(true)
    try {
      const c = await api.setConfig(p)
      setConfig(c)
    } finally { setBusy(false) }
  }

  // The --lan flag applies to this process only; the toggle cannot turn it off
  const lanByFlag = !!cfg?.lan_enabled && cfg.lan_persisted === false
  const setLan = (on: boolean) => {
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
    return days > 0 ? tr('{0}d {1}h', '{0} 天 {1} 小时', days, h) : tr('{0}h {1}m', '{0} 小时 {1} 分', h, m)
  })() : '—'

  return (
    <div className="about-grid" data-editing={busy || retDays !== (cfg?.log_retention_days ?? 7) || undefined}>
      <div className="about-card" data-section="mac">
        <h3>{tr('This Mac', '本机配置')}</h3>
        {macRows(d, snapshot, uptime).map(([k, v]) => (
          <div className="kv" key={k}>
            <span className="k">{k}</span>
            {d?.serial && v === d.serial ? <Serial value={v} /> : <span className="v">{v}</span>}
          </div>
        ))}
      </div>

      {CAN_EDIT && <>
      <div className="about-col">
      {/* Editable only on this Mac: a page opened over the LAN follows the Mac's settings */}
      {IS_LOCAL && (
        <div className="about-card" data-section="appearance">
          <h3>{tr('Appearance and menu bar', '外观与菜单栏')}</h3>
          <div className="switch-row">
            <span>{tr('Follow system appearance', '明暗跟随系统')}</span>
            <Toggle on={scheme === 'auto'} disabled={!cfg || oneScheme} onChange={(v) => patch({ color_scheme: v ? 'auto' : systemScheme() })} />
          </div>
          {oneScheme
            ? <div className="hint switch-hint">{tr('This theme has a single colour scheme.', '这个主题只有一种配色。')}</div>
            : scheme !== 'auto' && (
              <div className="switch-row">
                <span>{tr('Appearance', '明暗模式')}</span>
                <span className="seg" role="group">
                  <button className={scheme === 'light' ? 'active' : ''} aria-pressed={scheme === 'light'} onClick={() => patch({ color_scheme: 'light' })}>{tr('Light', '浅色')}</button>
                  <button className={scheme === 'dark' ? 'active' : ''} aria-pressed={scheme === 'dark'} onClick={() => patch({ color_scheme: 'dark' })}>{tr('Dark', '深色')}</button>
                </span>
              </div>
            )}
          <div className="switch-row">
            <span>{tr('Dock icon', 'Dock 图标')}</span>
            <Toggle on={cfg?.dock_icon ?? true} disabled={!cfg} onChange={(v) => patch({ dock_icon: v })} />
          </div>
          <div className="switch-row">
            <span>{tr('Menu bar readout', '菜单栏读数')}</span>
            <Toggle on={cfg?.tray_readout ?? false} disabled={!cfg} onChange={(v) => patch({ tray_readout: v })} />
          </div>
          <div className="switch-row">
            <span>{tr('Menu bar panel', '菜单栏面板')}</span>
            <Toggle on={cfg?.tray_popover ?? false} disabled={!cfg} onChange={(v) => patch({ tray_popover: v })} />
          </div>
        </div>
      )}

      <div className="about-card" data-section="service">
        <h3>{tr('Service and access', '服务与访问')}</h3>
        <div className="kv">
          <span className="k">{tr('Status', '状态')}</span>
          <span className="v"><span className="status-dot ok" />{tr('Running', '运行中')}{busy && ' …'}</span>
        </div>
        <div className="kv" data-setting="sample-interval" style={{ alignItems: 'center' }}>
          <span className="k">{tr('Sampling interval', '采样间隔')}</span>
          <span className="v">
            <span className="seg" role="group">
              {SAMPLE_INTERVALS.map((s) => {
                const on = (cfg?.sample_interval_s ?? 1) === s
                return <button key={s} className={on ? 'active' : ''} aria-pressed={on} disabled={!cfg} onClick={() => patch({ sample_interval_s: s })}>{s}</button>
              })}
            </span> {tr('seconds', '秒')}
          </span>
        </div>
        <div className="kv" data-setting="retention">
          <span className="k">{tr('Data retention', '日志保留时长')}</span>
          <span className="v">
            <input
              type="number" min={1} value={retDays ?? ''} style={inputStyle}
              onChange={(e) => setRetDays(e.target.value === '' ? null : parseInt(e.target.value, 10))}
              onBlur={() => { if (retDays != null && retDays >= 1 && retDays !== (cfg?.log_retention_days ?? 7)) patch({ log_retention_days: retDays }) }}
            /> {tr('days', '天')}
          </span>
        </div>
        <div className="switch-row">
          <span>{tr('Local network access', '局域网访问')}</span>
          <Toggle on={cfg?.lan_enabled ?? false} disabled={!cfg || busy || lanByFlag} onChange={setLan} />
        </div>
        {cfg?.lan_enabled && (
          <div className="hint switch-hint">
            {lanByFlag
              ? tr('Turned on by the --lan flag for this run. Restart without the flag to turn it off.', '本次由 --lan 启动参数打开；去掉该参数重启后关闭。')
              : tr('Devices on this network can open the address below and sign in with an access token. The connection is not encrypted, so only use it on a network you trust.', '同一网络内的设备可以打开下方地址，用访问 token 登录。连接未加密，请只在可信网络中开启。')}
          </div>
        )}
        <div className="kv">
          <span className="k">{tr('Port', '端口')}</span>
          <span className="v">
            <input
              type="number" defaultValue={cfg?.port ?? 8787}
              onInput={e => { e.currentTarget.toggleAttribute('data-editing', e.currentTarget.value !== String(cfg?.port)) }} style={{ width: 80, background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, padding: '3px 6px' }}
              onBlur={e => {
                const input = e.currentTarget
                const port = Number(input.value)
                if (port > 0 && port !== cfg?.port) void patch({ port }).then(() => {
                  if (Number(input.value) === port) input.removeAttribute('data-editing')
                })
              }}
            />
          </span>
        </div>
        <div style={{ marginTop: 10 }}>
          <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>{tr('LAN address', 'LAN 地址')}{cfg?.lan_enabled ? '' : tr(' (local only)', '（未暴露，仅本机）')}</div>
          <CopyField value={cfg?.lan_url ?? `http://127.0.0.1:${cfg?.port ?? 8787}`} />
        </div>
        {cfg?.lan_enabled && cfg.mdns_name && (
          <div style={{ marginTop: 8 }}>
            <div className="k" style={{ color: 'var(--text2)', fontSize: 12 }}>mDNS</div>
            <CopyField value={cfg.mdns_name} />
          </div>
        )}
        {IS_LOCAL && <Tokens lanUrl={cfg?.lan_url ?? ''} lanOn={!!cfg?.lan_enabled} />}
        {token() && (
          <div className="switch-row">
            <span>{tr('Signed in with an access token', '已用访问 token 登录')}</span>
            <button className="chip" data-action="sign-out" onClick={() => { setToken(null); useStore.getState().setAuth('login') }}>{tr('Sign out', '退出登录')}</button>
          </div>
        )}
        <div className="hint">{tr('Remote clients authenticate with an access token. API requests pass it in the Authorization: Bearer header or the token query parameter.', '远程客户端通过访问 token 进行身份验证。API 请求可通过 Authorization: Bearer 请求头或 token 查询参数传递。')}</div>
      </div>
      </div>

      <div className="about-card" data-section="cards" style={{ gridColumn: '1 / -1' }}>
        <h3>{tr('Cards', '卡片')}</h3>
        <CardLists />
        <div className="chip-label">{tr('Extra metric cards', '附加指标卡')}</div>
        <div className="chip-groups" data-cards="metrics">
          {SERIES_GROUPS.map(([group, en, zh]) => {
            const options = metricOptions.filter((o) => o.group === group)
            if (!options.length) return null
            return (
              <div className="chip-group" key={group} data-group={group}>
                <span className="chip-group-name">{tr(en, zh)}</span>
                <div className="chip-row">
                  {options.map((o) => {
                    const on = (config?.custom_series ?? []).includes(o.id)
                    return (
                      <button
                        key={o.id} data-series={o.id} title={o.id}
                        className={`chip ${on ? 'on' : ''}`} aria-pressed={on}
                        onClick={() => {
                          const cur = config?.custom_series ?? []
                          patch({ custom_series: on ? cur.filter((x) => x !== o.id) : [...cur, o.id] })
                        }}
                      >
                        {seriesLabel(o, d)}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      </>}
      <div className="about-card" data-section="diagnostics" style={{ gridColumn: '1 / -1' }}>
        <h3>{tr('Collector diagnostics', '采集器诊断')}</h3>
        <div className="diag-grid">
          {collectors.map((c) => (
            <div className="diag-row" key={c.name}>
              <span className={`status-dot ${c.status === 'ok' ? 'ok' : c.status === 'degraded' ? 'warn' : 'missing'}`} />
              <span className="dname">{c.name}</span>
              <span className="ddetail">{c.detail}</span>
              {CAN_EDIT && c.name.startsWith('power') && c.status !== 'ok' && (
                <button className="link-btn" onClick={() => { api.powerSudo(true).catch(() => {}) }}>{tr('Grant access', '授予权限')}</button>
              )}
            </div>
          ))}
        </div>
        <div className="kv" style={{ marginTop: 10 }}>
          <span className="k">{tr('Vitals resource usage', 'Vitals 自身占用')}</span>
          <span className="v">{self ? <>
            CPU {self.cpu_pct.toFixed(1)}%
            {/* The app's whole memory: its own process plus the WebKit helpers it owns, on the
                same basis Activity Monitor uses. RSS stays in /metrics and the collector diagnostics. */}
            {selfMemMb != null && <> · {tr('Memory', '内存')} {selfMemMb.toFixed(0)} MB</>}
          </> : '—'}</span>
        </div>
        <div className="kv">
          <span className="k">{tr('Privileged helper', '特权助手（root daemon）')}</span>
          <span className="v">
            {/* The helper reads power, frequency, GPU, ANE and SMC fan metrics without password prompts */}
            {helper == null ? '—' : helper.installed ? (helper.socket ? tr('Running · no prompts', '运行中 · 零弹窗') : tr('Installed · socket unavailable', '已安装 · socket 未起')) : tr('Not installed', '未安装')}
            {/* The button stays when the helper is installed: after a Vitals upgrade a reinstall puts the new binary in place */}
            {CAN_EDIT && helper != null && (
              <button className="link-btn" style={{ marginLeft: 8 }} disabled={installing} onClick={installHelper}>
                {installing ? tr('Installing helper…', '正在安装特权助手…') : helper.installed ? tr('Reinstall', '重新安装') : tr('Install', '安装')}</button>
            )}
          </span>
        </div>
        <div className="kv">
          <span className="k">{tr('Version', '版本')}</span>
          <span className="v">Vitals {version} · build {config?.build ?? 'dev'} · vitalsd</span>
        </div>
        <div className="kv">
          <span className="k">GitHub</span>
          <a
            className="v about-link" href={PROJECT_URL} target="_blank" rel="noreferrer"
            onClick={(e) => { if (IN_APP) { e.preventDefault(); panelAction('github') } }}
          >github.com/LoveHRTF/Vitals</a>
        </div>
      </div>

    </div>
  )
}