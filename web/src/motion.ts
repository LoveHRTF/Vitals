// Springs for card reordering, yielding and dropping.
import { cssVar } from './theme'

export interface Spring {
  /** Progress samples from 0 to 1, evenly spaced, both ends included. An underdamped spring overshoots 1 on the way. */
  values: number[]
  /** Milliseconds */
  duration: number
}

/** Damped spring with mass 1. */
export function spring(stiffness: number, damping: number, steps = 30): Spring {
  const w0 = Math.sqrt(stiffness)
  const zeta = damping / (2 * w0)
  // Settled when the amplitude has decayed to 0.2%
  const settle = Math.min(1.1, Math.log(500) / (Math.min(zeta, 1) * w0))
  const at = (t: number) => {
    if (zeta < 1) {
      const wd = w0 * Math.sqrt(1 - zeta * zeta)
      return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t))
    }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t)
  }
  const values = Array.from({ length: steps + 1 }, (_, i) => (i === steps ? 1 : at((settle * i) / steps)))
  return { values, duration: Math.round(settle * 1000) }
}

export function reorderSpring(): Spring {
  const stiffness = Number(cssVar('--reorder-stiffness', '300')) || 300
  const damping = Number(cssVar('--reorder-damping', '28')) || 28
  return spring(stiffness, damping)
}

export function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Keyframes from an offset (dx, dy), scale (sx, sy), tilt in degrees and overall scale `lift` back to rest. */
export function settleFrames(s: Spring, from: { dx: number; dy: number; sx?: number; sy?: number; tilt?: number; lift?: number }): Keyframe[] {
  const { dx, dy, sx = 1, sy = 1, tilt = 0, lift = 1 } = from
  return s.values.map((p) => {
    const r = 1 - p
    const scaleX = (1 + (sx - 1) * r) * (1 + (lift - 1) * r)
    const scaleY = (1 + (sy - 1) * r) * (1 + (lift - 1) * r)
    return { transform: `translate(${(dx * r).toFixed(2)}px, ${(dy * r).toFixed(2)}px) rotate(${(tilt * r).toFixed(2)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})` }
  })
}
