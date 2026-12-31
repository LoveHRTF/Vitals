// 跟着指针走的高光：这里只做一件事——把指针在卡片里的位置写进那张卡片的 --mx / --my。
// 亮点长什么样、怎么淡入淡出都在风格的样式里（现在只有液态玻璃读这两个变量），别的风格不受影响。
export function installSpotlight(): void {
  // 系统设了“减弱动态效果”就不跟：亮点留在样式给的默认位置
  const still = window.matchMedia('(prefers-reduced-motion: reduce)')
  let card: HTMLElement | null = null
  let x = 0
  let y = 0
  let queued = false

  const write = () => {
    queued = false
    if (!card || !card.isConnected) return
    const box = card.getBoundingClientRect()
    card.style.setProperty('--mx', `${Math.round(x - box.left)}px`)
    card.style.setProperty('--my', `${Math.round(y - box.top)}px`)
  }

  document.addEventListener(
    'pointermove',
    e => {
      if (e.pointerType === 'touch' || still.matches) return
      const hit = e.target instanceof Element ? e.target.closest<HTMLElement>('.card') : null
      if (!hit) return
      card = hit
      x = e.clientX
      y = e.clientY
      // 一帧最多写一次
      if (!queued) {
        queued = true
        requestAnimationFrame(write)
      }
    },
    { passive: true },
  )
}
