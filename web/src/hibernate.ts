import { IN_APP, IS_COMPACT } from './panel'
import { useStore } from './store'
import { PRESETS } from './types'

// Only five numbers cross the native boundary. Never keep credentials or form
// data in a URL, a file or localStorage. The fragment is consumed on first load.
export function restoreDashboard(): number {
  if (!IN_APP || IS_COMPACT) return 0
  if (/^#\d+(,\d+){4}$/.test(location.hash)) {
    const [about, top, from, to, asked] = location.hash.slice(1).split(',').map(Number)
    history.replaceState(null, '', location.pathname + location.search)
    const preset = PRESETS.find(p => p.seconds === from)
    if (to) useStore.getState().setTimeMode({ kind: 'custom', from, to })
    else if (preset) useStore.getState().setTimeMode({ kind: 'preset', ...preset })
    if (about) useStore.getState().setView('about')
    if (asked) {
      try { sessionStorage.setItem('vitals.helperPrompt', '1') } catch { /* storage unavailable */ }
    }
    return top
  }
  return 0
}

export function prepareSleep() {
  const { auth, expanded, view, timeMode, config } = useStore.getState()
  const main = document.querySelector<HTMLElement>('.app > .main')
  if (!IN_APP || IS_COMPACT || !main || !config || auth !== 'ok' || expanded) return
  if (document.querySelector('.dragging, .sorting, .prompt-overlay, .card-menu-pop, [data-editing]')) return
  if (view === 'about') {
    if (!main.querySelector('.about-grid')) return
    if (main.querySelector<HTMLInputElement>('.token-new input')?.value) return
  }
  if (main.querySelector('input:invalid, textarea, [contenteditable=true]')) return
  if (Array.from(document.querySelectorAll<HTMLInputElement>('.custom-range input')).some(el => !el.value || !el.validity.valid)) return
  let asked = false
  try { asked = !!sessionStorage.getItem('vitals.helperPrompt') } catch { /* storage unavailable */ }
  const range = timeMode.kind === 'preset' ? [timeMode.seconds, 0] : [timeMode.from, timeMode.to]
  const state = [Number(view === 'about'), Math.max(0, Math.round(main.scrollTop)), ...range, +asked]
  window.location.href = '/__panel/sleep/' + state.join(',')
}

// Lazy settings and the hardware-dependent cards can grow the page in stages.
export function restoreScroll(top: number) {
  const main = document.querySelector<HTMLElement>('.app > .main')
  if (!main || !top) return
  const observer = new MutationObserver(restore)
  const timer = window.setTimeout(stop, 3000)
  function stop() {
    observer.disconnect()
    clearTimeout(timer)
    main?.removeEventListener('wheel', stop)
    main?.removeEventListener('pointerdown', stop)
  }
  function restore() {
    if (!main) return
    main.scrollTop = top
    if (Math.abs(main.scrollTop - top) <= 1) stop()
  }
  observer.observe(main, { childList: true, subtree: true })
  main.addEventListener('wheel', stop)
  main.addEventListener('pointerdown', stop)
  restore()
  return stop
}
