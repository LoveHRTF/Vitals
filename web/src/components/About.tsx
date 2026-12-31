import { isZh, tr } from '../i18n'
// 设置页：本机配置 / 外观与菜单栏 / 服务与访问 / 卡片 / 采集器诊断。
// 开关的名字只写名词（“局域网访问”“菜单栏面板”），不写整句；macOS 顶上那一条统一叫“菜单栏 / Menu bar”。
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { api, setToken, token, type AccessToken } from '../api'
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

// 访问 token：别的设备在登录页输入其中一个。可以有多个（一台设备一个），各自轮换、删除。只在这台 Mac 上能看到和管理。
function Tokens({ lanUrl, lanOn }: { lanUrl: string; lanOn: boolean }) {
  const [list, setList] = useState<AccessToken[] | null>(null)
  const [name, setName] = useState('')
  const [shown, setShown] = useState<Record<string, boolean>>({})
  // 轮换 / 删除要点两次：第一次变成“确认”，几秒不点就恢复
  const [armed, setArmed] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)
  useEffect(() => {
    const load = () => api.tokens().then(setList).catch(() => {})
    load()
    const iv = setInterval(load, 5000)
    return () => clearInterval(iv)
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
      try { document.execCommand('copy') } catch { /* 复制不了就算了 */ }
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
    if (s < 3600) return tr(`used ${Math.floor(s / 60)} min ago`, `${Math.floor(s / 60)} 分钟前用过`)
    if (s < 86400) return tr(`used ${Math.floor(s / 3600)} h ago`, `${Math.floor(s / 3600)} 小时前用过`)
    return tr(`used ${Math.floor(s / 86400)} d ago`, `${Math.floor(s / 86400)} 天前用过`)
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
            <span className="token-meta">{tr('created', '生成于')} {new Date(t.created * 1000).toLocaleDateString(isZh() ? 'zh-CN' : 'en-US')} · {ago(t.last_used)}</span>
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
            <button className={`link-btn${armed === `r:${t.id}` ? ' armed' : ''}`} data-action="rotate" onClick={confirmThen(`r:${t.id}`, () => api.rotateToken(t.id))}>
              {armed === `r:${t.id}` ? tr('Rotate now? The old one stops working', '确认轮换？旧的立即失效') : tr('Rotate', '轮换')}
            </button>
            <button className={`link-btn danger${armed === `d:${t.id}` ? ' armed' : ''}`} data-action="delete" onClick={confirmThen(`d:${t.id}`, () => api.deleteToken(t.id))}>
              {armed === `d:${t.id}` ? tr('Delete now? Devices using it are signed out', '确认删除？用它的设备会被登出') : tr('Delete', '删除')}
            </button>
          </div>
        </div>
      ))}
      <form className="copy-row token-new" onSubmit={create}>
        <input value={name} maxLength={40} placeholder={tr('Name, e.g. iPhone', '名字，比如 iPhone')} onChange={(e) => setName(e.target.value)} />
        <button type="submit">{tr('Generate token', '生成 token')}</button>
      </form>
      <div className="hint">{tr('Each token is 256 random bits, base64-encoded. Give every device its own, so one can be rotated or deleted without signing the others out.', '每个 token 是 256 位随机数的 base64 编码。建议一台设备一个：轮换或删除其中一个，不影响别的设备。')}</div>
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

// 只有一种配色的颜色主题：明暗模式的设置对它不起作用
const SINGLE_SCHEME = ['pink']

// 主界面的固定卡片（顺序同默认卡序；硬盘按盘展开，插在风扇后面）
const DASHBOARD_CARDS: [string, string, string][] = [
  ['cpu', 'CPU', 'CPU'], ['mem', 'Memory', '内存'], ['gpu', 'GPU', 'GPU'], ['power', 'Power', '功耗'],
  ['temp', 'Temperature', '温度'], ['fan', 'Fans', '风扇'], ['disk', '', ''],
  ['net', 'Network', '网络'], ['battery', 'Battery', '电池'], ['proc', 'Processes', '进程'],
]

// 附加指标卡可选的序列
const onOff = (v: string | undefined) => (v === 'On' ? tr('On', '已开启') : v === 'Off' ? tr('Off', '已关闭') : '')

/** “本机配置”的每一行。读不到的项不列（不留一排“—”）；笔记本才有的（电池）、要等后台取的，到了才出现 */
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
    [tr('GPU', '图形处理器'), [d.gpu_cores ? tr(`${d.gpu_cores} cores`, `${d.gpu_cores} 核`) : '', d.metal ?? ''].filter(Boolean).join(' · ')],
    [tr('Unified memory', '统一内存'), [`${d.ram_gb.toFixed(0)} GB`, d.memory_type ?? '', d.memory_vendor ?? ''].filter(Boolean).join(' · ')],
    [tr('Storage', '存储'), d.storage_total_gb ? `${d.storage_total_gb.toFixed(0)} GB (${(d.storage_free_gb ?? 0).toFixed(0)} GB ${tr('free', '可用')})` : '—'],
    [tr('Internal disk', '内置硬盘'), internalDisk(snapshot)],
    ...displayRows(d),
    [tr('System', '系统'), `${d.os}${d.os_build ? ` (${d.os_build})` : ''}`],
    [tr('Kernel', '内核'), d.kernel],
    [tr('Firmware', '固件'), d.firmware],
    [tr('Network name', '网络名称'), d.local_hostname],
    [tr('Started', '开机时间'), d.boot_ts ? new Date(d.boot_ts * 1000).toLocaleString(isZh() ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }) : ''],
    [tr('Uptime', '运行时间'), uptime],
    ['FileVault', onOff(d.filevault) || '—'],
    [tr('System Integrity Protection', '系统完整性保护'), onOff(d.sip)],
    [tr('Activation Lock', '激活锁'), onOff(d.activation_lock)],
    ...batteryRows(snapshot),
  ]
  return rows.filter((r): r is [string, string] => !!r[1])
}

/** 显示器：一块一行（名字 · 物理分辨率 · 刷新率）。后台那份还没到时先用主显示器的分辨率 */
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

/** 内置硬盘的型号（来自 SMART） */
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
  const fanKey = snapshot?.fans.map((f) => f.name).join(',') ?? ''
  const metricOptions = useMemo(() => seriesOptions(snapshot), [fanKey, snapshot?.battery == null, d?.core_types?.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const self = snapshot?.selfmon
  const collectors = snapshot?.collectors ?? []
  const cfg = config
  const scheme = cfg?.color_scheme ?? 'auto'
  const oneScheme = SINGLE_SCHEME.includes(cfg?.theme ?? '')
  // 主界面卡片的清单：没有的硬件不列（无风扇 / 无电池），硬盘一块盘一项
  const hiddenCards = cfg?.hidden_cards ?? []
  const dashboardCards: [string, string][] = DASHBOARD_CARDS.flatMap(([id, en, zh]): [string, string][] => {
    if (id === 'disk') return (snapshot?.disk.devices ?? []).map((disk) => [`disk-${disk.name}`, disk.display_name || disk.name])
    if (snapshot && id === 'fan' && snapshot.fans.length === 0) return []
    if (snapshot && id === 'battery' && snapshot.battery == null) return []
    return [[id, tr(en, zh)]]
  })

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
      <div className="about-card" data-section="mac">
        <h3>{tr('This Mac', '本机配置')}</h3>
        {macRows(d, snapshot, uptime).map(([k, v]) => (
          <div className="kv" key={k}><span className="k">{k}</span><span className="v">{v}</span></div>
        ))}
      </div>

      <div className="about-col">
      {/* 外观与菜单栏：只在这台 Mac 上能改（经局域网打开的页面跟着桌面的设置走，自己不能设） */}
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

      {/* 服务与访问 */}
      <div className="about-card" data-section="service">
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
              type="number" defaultValue={cfg?.port ?? 8787} style={{ width: 80, background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 6, padding: '3px 6px' }}
              onBlur={(e) => { const p = parseInt(e.target.value); if (p > 0 && p !== cfg?.port) patch({ port: p }) }}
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
        <div className="hint">{tr('Other devices open the address above and sign in with a token. Scripts can send it as an Authorization: Bearer header or ?token=….', '别的设备打开上面的地址，用 token 登录。脚本可以用 Authorization: Bearer 请求头或 ?token=… 带上它。')}</div>
      </div>
      </div>

      {/* 卡片：主界面上有哪些卡片都在这里选——固定卡片和附加指标卡是同一种操作（点一下显示 / 不显示） */}
      <div className="about-card" data-section="cards" style={{ gridColumn: '1 / -1' }}>
        <h3>{tr('Cards', '卡片')}</h3>
        <div className="chip-label">{tr('Dashboard cards', '主界面卡片')}</div>
        <div className="chip-row" data-cards="dashboard">
          {dashboardCards.map(([id, label]) => {
            const on = !hiddenCards.includes(id)
            return (
              <button
                key={id} className={`chip ${on ? 'on' : ''}`} aria-pressed={on} data-card-id={id} disabled={!cfg}
                onClick={() => patch({ hidden_cards: on ? [...hiddenCards, id] : hiddenCards.filter((x) => x !== id) })}
              >
                {label}
              </button>
            )
          })}
        </div>
        <div className="chip-label">{tr('Extra metric cards', '附加指标卡')}</div>
        {/* 按类别分组；本机没有的硬件不列出来（与主界面不显示风扇卡 / 电池卡一致） */}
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
                        {seriesLabel(o, d, isZh())}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      {/* 采集器诊断 */}
      <div className="about-card" data-section="diagnostics" style={{ gridColumn: '1 / -1' }}>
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

    </div>
  )
}