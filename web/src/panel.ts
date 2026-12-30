// 菜单栏面板：App 把同一个页面以 ?panel=1 装进点菜单栏图标弹出的小窗里。
// 面板里所有卡片排成一列，只读——不能拖、不能改大小、不能展开；底部是“打开 / 退出”。
export const IS_PANEL = new URLSearchParams(window.location.search).has('panel')

/** 面板里的操作交给原生一侧：导航到 /__panel/<action>，App 拦下这次导航并执行，页面留在原地 */
export function panelAction(action: 'open' | 'quit') {
  window.location.href = `/__panel/${action}`
}
