import { useEffect, useRef, useState } from 'react'
import { api, setToken } from '../api'
import { tr } from '../i18n'
import { useStore } from '../store'

// Other devices land here first and enter an access token generated on the Mac.
// Until they sign in, this is the whole page: no cards load and no stream opens.
export function Login() {
  const { auth, authInfo, authNote, setAuth } = useStore()
  const [value, setValue] = useState('')
  const [show, setShow] = useState(false)
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'wrong' | 'network' | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [auth])

  useEffect(() => {
    if (auth !== 'unreachable') return
    const retry = () => api.auth().then((info) => setAuth(info.ok ? 'ok' : 'login', info)).catch(() => {})
    const iv = setInterval(retry, 3000)
    return () => clearInterval(iv)
  }, [auth, setAuth])

  if (auth === 'checking') return <div className="main login" data-state="checking" />

  if (auth === 'unreachable') {
    return (
      <div className="main login" data-state="unreachable">
        <div className="login-card about-card">
          <div className="brand login-brand">Vitals<span className="dot">.</span></div>
          <h2>{tr('Can’t reach Vitals', '连不上 Vitals')}</h2>
          <p className="login-text">{tr('The Mac may be asleep or off the network, or Vitals is not running. Trying again every few seconds.', '那台 Mac 可能睡眠了、不在这个网络里，或者 Vitals 没在运行。每隔几秒会自动重试。')}</p>
          <button className="chip on login-submit" onClick={() => window.location.reload()}>{tr('Try again', '重试')}</button>
        </div>
      </div>
    )
  }

  const lanOff = authInfo != null && !authInfo.lan
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const candidate = value.trim()
    if (!candidate || busy) return
    setBusy(true)
    setError(null)
    try {
      const info = await api.auth(candidate)
      if (info.ok) {
        setToken(candidate, remember)
        setAuth('ok', info)
      } else {
        setError('wrong')
        input.current?.select()
      }
    } catch {
      setError('network')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="main login" data-state="login">
      <form className="login-card about-card" onSubmit={submit}>
        <div className="brand login-brand">Vitals<span className="dot">.</span></div>
        <h2>{tr('Sign in', '登录')}</h2>
        <p className="login-text">
          {lanOff
            ? tr('Local network access is turned off on the Mac. Turn it on in Vitals: Settings › Service and access.', '那台 Mac 上的局域网访问是关着的。请在 Mac 上的 Vitals 里打开：设置 › 服务与访问。')
            : tr('Enter an access token for this Mac. Tokens are created in Vitals on the Mac: Settings › Service and access.', '输入这台 Mac 的访问 token。token 在 Mac 上的 Vitals 里生成：设置 › 服务与访问。')}
        </p>
        {authNote === 'revoked' && !error && (
          <div className="login-error" role="status">{tr('The token saved on this device no longer works. It was deleted or rotated.', '这台设备上记着的 token 已经失效（被删除或轮换了）。')}</div>
        )}
        <label className="login-label" htmlFor="login-token">{tr('Access token', '访问 token')}</label>
        <div className="login-field">
          <input
            id="login-token" ref={input} type={show ? 'text' : 'password'} value={value} disabled={lanOff}
            autoComplete="current-password" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            placeholder={tr('Paste the token', '粘贴 token')}
            onChange={(e) => { setValue(e.target.value); setError(null) }}
          />
          <button type="button" className="login-show" onClick={() => setShow((v) => !v)} aria-pressed={show}>{show ? tr('Hide', '隐藏') : tr('Show', '显示')}</button>
        </div>
        {error && (
          <div className="login-error" role="alert">
            {error === 'wrong'
              ? tr('That token is not valid.', '这个 token 不对。')
              : tr('Could not reach Vitals. Check the connection and try again.', '连不上 Vitals。检查一下网络再试。')}
          </div>
        )}
        <label className="login-remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>{tr('Stay signed in on this device', '在这台设备上保持登录')}</span>
        </label>
        <button className="chip on login-submit" type="submit" disabled={busy || lanOff || !value.trim()}>
          {busy ? tr('Checking…', '正在验证…') : tr('Sign in', '登录')}
        </button>
        <div className="login-host">{window.location.host}</div>
      </form>
    </div>
  )
}
