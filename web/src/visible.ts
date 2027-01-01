// A page nobody can see does no work: a closed main window, the hidden menu bar panel and the hidden floating
// window are pages that stay loaded, and so is a browser tab in the background.
import { useEffect, useState } from 'react'

/** False while the page is hidden. */
export function usePageShown(): boolean {
  const [shown, setShown] = useState(!document.hidden)
  useEffect(() => {
    const onChange = () => setShown(!document.hidden)
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  return shown
}

/** setInterval that stops while the page is hidden and runs once at the moment it is shown again. Returns the stop function. */
export function everyWhileVisible(fn: () => void, ms: number): () => void {
  let timer = document.hidden ? undefined : window.setInterval(fn, ms)
  const onChange = () => {
    clearInterval(timer)
    timer = undefined
    if (!document.hidden) {
      fn()
      timer = window.setInterval(fn, ms)
    }
  }
  document.addEventListener('visibilitychange', onChange)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onChange)
  }
}
