// 悬浮窗：只放几张图的小窗，一直在最前面（类似 Intel Power Gadget 的样子）。
// 页面是同一个前端加 ?gauge=1；显示哪些卡片、什么顺序，在设置 → 卡片 → 悬浮窗。
import { IN_APP, panelAction } from './panel'

const WIDTH = 340
const HEIGHT = 560

type PipApi = { requestWindow(options: { width: number; height: number }): Promise<Window> }

/**
 * 从完整界面切到悬浮窗。
 *   · App 里：交给原生一侧——主窗口收起，悬浮窗浮在所有窗口上面。
 *   · 浏览器里：Chromium 系有“文档画中画”，开出来的窗口本身就置顶；别的浏览器只能开一个普通小窗
 *     （网页没法让自己的窗口置顶）。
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
    } catch { /* 用户没给权限、或浏览器拒绝：退到普通小窗 */ }
  }
  window.open('/?gauge=1', 'vitals-gauge', `popup,width=${WIDTH},height=${HEIGHT}`)
}

/** 悬浮窗里的“完整界面”有没有地方可回：画中画里的页面是嵌在框里的，关窗口就是回去 */
export const GAUGE_CAN_RETURN = window.parent === window

/** 从悬浮窗回到完整界面 */
export function leaveGauge() {
  if (IN_APP) { panelAction('full'); return }
  if (window.opener && !window.opener.closed) {
    try { window.opener.focus() } catch { /* 开它的页面已经不在了 */ }
    window.close()
    return
  }
  window.location.href = '/'
}
