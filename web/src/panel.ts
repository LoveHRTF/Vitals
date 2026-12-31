// 同一个页面的两种窄界面：
//   · 菜单栏面板（?panel=1）：App 装进点菜单栏图标弹出的小窗里。
//   · 悬浮窗（?gauge=1）：一个始终在最前面的小窗，只放几张图。
// 两者里卡片都排成一列，只读——不能拖、不能改大小、不能展开。
import { SURFACE } from './cards'

export const IS_PANEL = SURFACE === 'panel'
export const IS_GAUGE = SURFACE === 'gauge'
/** 窄界面（面板或悬浮窗）：单列、小卡、只读 */
export const IS_COMPACT = IS_PANEL || IS_GAUGE
/** 页面是不是开在 Vitals App 的窗口里（App 给自己的窗口加 app=1；浏览器里没有） */
export const IN_APP = new URLSearchParams(window.location.search).has('app')

/** 交给原生一侧的操作：导航到 /__panel/<action>，App 拦下这次导航并执行，页面留在原地 */
export function panelAction(action: 'open' | 'quit' | 'gauge' | 'full' | `size/${number}`) {
  window.location.href = `/__panel/${action}`
}
