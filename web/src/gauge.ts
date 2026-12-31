// Floating window: a small always-on-top window with a few charts. It is the same front end
// with ?gauge=1; Settings → Cards → Floating window sets which cards it shows and their order.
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
      frame.src = '/?gauge=1'
      frame.style.cssText = 'display:block;border:0;width:100vw;height:100vh'
      win.document.body.append(frame)
      return
    } catch { /* denied by the user or the browser: fall back to a popup */ }
  }
  window.open('/?gauge=1', 'vitals-gauge', `popup,width=${WIDTH},height=${HEIGHT}`)
}

/** False inside Picture-in-Picture, where the page is in an iframe and closing the window is the way back. */
export const GAUGE_CAN_RETURN = window.parent === window

export function leaveGauge() {
  if (IN_APP) { panelAction('full'); return }
  if (window.opener && !window.opener.closed) {
    try { window.opener.focus() } catch { /* the opener page is gone */ }
    window.close()
    return
  }
  window.location.href = '/'
}
