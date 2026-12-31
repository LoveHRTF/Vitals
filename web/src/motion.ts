// 弹簧动画：卡片换位、让位、落地都用它。比固定时长的缓动曲线自然——起步快、到位前有一点惯性，
// 被打断时（上一次让位还没走完又换了一次）从当前位置接着走，不会跳。
import { cssVar } from './theme'

export interface Spring {
  /** 0 → 1 的进度采样（等间隔，含首尾；欠阻尼时中途会略超过 1） */
  values: number[]
  /** 走完需要的毫秒数 */
  duration: number
}

/** 质量为 1 的阻尼弹簧。stiffness 越大越快，damping 越小回弹越明显 */
export function spring(stiffness: number, damping: number, steps = 30): Spring {
  const w0 = Math.sqrt(stiffness)
  const zeta = damping / (2 * w0)
  // 振幅衰减到 0.2% 就算到位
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

/** 当前界面风格的换位弹簧（各风格在 CSS 里用 --reorder-stiffness / --reorder-damping 调手感） */
export function reorderSpring(): Spring {
  const stiffness = Number(cssVar('--reorder-stiffness', '300')) || 300
  const damping = Number(cssVar('--reorder-damping', '28')) || 28
  return spring(stiffness, damping)
}

export function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 从“偏移 (dx, dy)、缩放 (sx, sy)、倾斜 tilt°、整体放大 lift”回到原位的关键帧 */
export function settleFrames(s: Spring, from: { dx: number; dy: number; sx?: number; sy?: number; tilt?: number; lift?: number }): Keyframe[] {
  const { dx, dy, sx = 1, sy = 1, tilt = 0, lift = 1 } = from
  return s.values.map((p) => {
    const r = 1 - p
    const scaleX = (1 + (sx - 1) * r) * (1 + (lift - 1) * r)
    const scaleY = (1 + (sy - 1) * r) * (1 + (lift - 1) * r)
    return { transform: `translate(${(dx * r).toFixed(2)}px, ${(dy * r).toFixed(2)}px) rotate(${(tilt * r).toFixed(2)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})` }
  })
}
