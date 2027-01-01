// Floating window: a small always-on-top window with a few charts. It is the same front end
// with ?gauge=1; Settings → Cards → Floating window sets which cards it shows and their order.
import { GAUGE_WINDOW } from './cards'
import { IN_APP, panelAction } from './panel'

const WIDTH = 340
const HEIGHT = 560

type PipApi = { requestWindow(options: { width: number; height: number }): Promise<Window> }

/**
 * Switches from the full view to the floating window. In the app the native side does it.
 * In Chromium browsers Document Picture-in-Picture gives an always-on-top window; other
 * browsers get a plain popup, because a page cannot keep its own window on top.
 */
export async function openGauge() {
  if (IN_APP) { panelAction('gauge'); return }
  const pip = (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture
  if (pip) {
    try {
      const win = await pip.requestWindow({ width: WIDTH, height: HEIGHT })
      win.document.title = 'Vitals'
      win.document.body.style.cssText = 'margin:0;overflow:hidden;background:#000'
      const frame = win.document.createElement('iframe')
      frame.name = GAUGE_WINDOW
      frame.src = '/'
      frame.style.cssText = 'display:block;border:0;width:100vw;height:100vh'
      win.document.body.append(frame)
      return
    } catch { /* denied by the user or the browser: fall back to a popup */ }
  }
  window.open('/', GAUGE_WINDOW, `popup,width=${WIDTH},height=${HEIGHT}`)
}

/**
 * Back to the full view. In a browser a page cannot bring the tab that opened it to the front,
 * so the dashboard opens in a new tab and the floating window closes.
 */
export function leaveGauge() {
  if (IN_APP) { panelAction('full'); return }
  const full = window.open('/', '_blank')
  if (!full) {
    // Blocked: turn this window into the dashboard.
    window.name = ''
    window.location.href = '/'
    return
  }
  // In Picture-in-Picture the page is a frame; the window to close is the parent.
  const own = window.parent !== window ? window.parent : window
  own.close()
}
