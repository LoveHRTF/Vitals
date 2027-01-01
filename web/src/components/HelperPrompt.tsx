// Shown once per launch in the app's main window while the privileged helper is not installed:
// without it CPU, GPU and Neural Engine power, CPU frequency and GPU load stay empty.
import { useEffect, useState } from 'react'
import { api } from '../api'
import { tr } from '../i18n'
import { IN_APP } from '../panel'

// sessionStorage lasts as long as the app's window: a reload does not ask again, the next launch does.
const ASKED = 'vitals.helperPrompt'

export function HelperPrompt() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!IN_APP) return
    try { if (sessionStorage.getItem(ASKED)) return } catch { /* ask */ }
    api.helperStatus().then((h) => { if (!h.installed) setOpen(true) }).catch(() => {})
  }, [])

  if (!open) return null
  const close = () => {
    try { sessionStorage.setItem(ASKED, '1') } catch { /* asks again after a reload */ }
    setOpen(false)
  }
  const install = async () => {
    setBusy(true)
    try { await api.helperInstall() } catch { /* the password prompt was cancelled */ }
    close()
  }
  return (
    <div className="prompt-overlay" data-prompt="helper">
      <div className="prompt-box" role="dialog" aria-modal="true">
        <div className="section-title">{tr('Install the helper', '安装特权助手')}</div>
        <div className="prompt-text">
          {tr(
            'Vitals needs its helper to read CPU, GPU, and Neural Engine power, CPU frequency, and GPU load. macOS asks for an administrator password once.',
            'Vitals 需要特权助手才能读取 CPU、GPU、神经引擎功耗，以及 CPU 频率和 GPU 负载。macOS 只会要求输入一次管理员密码。',
          )}
        </div>
        <div className="prompt-actions">
          <button className="icon-btn" disabled={busy} onClick={close}>{tr('Not now', '暂不安装')}</button>
          <button className="icon-btn primary" disabled={busy} onClick={install}>{tr('Install', '安装')}</button>
        </div>
      </div>
    </div>
  )
}
