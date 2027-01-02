// Pointer-following highlight: writes the pointer position inside a card to that card's --mx / --my.
// How the highlight looks is up to the theme CSS that reads the two variables.
export function installSpotlight(): void {
  // With reduced motion the highlight stays at the default position from the CSS
  const still = window.matchMedia('(prefers-reduced-motion: reduce)')
  let card: HTMLElement | null = null
  let x = 0
  let y = 0
  let queued = false

  const write = () => {
    queued = false
    const target = card
    card = null // do not retain the last hovered card after a theme or page change
    if (!target?.isConnected) return
    const box = target.getBoundingClientRect()
    target.style.setProperty('--mx', `${Math.round(x - box.left)}px`)
    target.style.setProperty('--my', `${Math.round(y - box.top)}px`)
  }

  document.addEventListener(
    'pointermove',
    e => {
      if (document.documentElement.dataset.theme !== 'glass' || e.pointerType === 'touch' || still.matches) return
      const hit = e.target instanceof Element ? e.target.closest<HTMLElement>('.card') : null
      if (!hit) return
      card = hit
      x = e.clientX
      y = e.clientY
      if (!queued) {
        queued = true
        requestAnimationFrame(write)
      }
    },
    { passive: true },
  )
}
