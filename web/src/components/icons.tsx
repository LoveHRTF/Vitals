interface P { size?: number; color?: string }

const base = (size: number, color: string) => ({
  width: size, height: size, viewBox: "0 0 24 24", fill: "none",
  stroke: color, strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const,
})

export const IconCpu = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><rect x="6" y="6" width="12" height="12" rx="2" /><rect x="9.5" y="9.5" width="5" height="5" rx="1" /><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" /></svg>
)
export const IconMem = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><rect x="3" y="7" width="18" height="10" rx="2" /><path d="M7 17v3M12 17v3M17 17v3M7 10v4M11 10v4M15 10v4" /></svg>
)
export const IconGpu = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><circle cx="9" cy="12" r="5" /><circle cx="9" cy="12" r="1.6" /><path d="M14 8h6v8h-6M17 8v8" /></svg>
)
export const IconTemp = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><path d="M10 4a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0V4z" /><path d="M12 9v6" /></svg>
)
export const IconPower = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2z" /></svg>
)
export const IconAne = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><path d="M12 3a4.5 4.5 0 0 0-4.4 5.5A4 4 0 0 0 6 16a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4 4 4 0 0 0-1.6-7.5A4.5 4.5 0 0 0 12 3z" /><path d="M12 8v8M9 11h6" /></svg>
)
export const IconDisk = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.8" fill={color} /></svg>
)
export const IconNet = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><path d="M12 3v18M12 3 7 8M12 3l5 5M5 21h14" /><path d="M8 13l4-4 4 4" /></svg>
)
export const IconBattery = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><rect x="2" y="8" width="17" height="9" rx="2" /><path d="M21 11v3" /><rect x="4.5" y="10.5" width="8" height="4" rx="1" fill={color} stroke="none" /></svg>
)
export const IconFan = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><circle cx="12" cy="12" r="2" /><path d="M12 10c0-4 1.5-6 4-6 1.5 0 2.5 1 2.5 2.5 0 2.5-2.5 3.5-6.5 3.5M14 12c3.4 0 5.6 1 6.4 3.2.5 1.4-.2 2.7-1.5 3.2-2.3.9-4-1.2-5.4-4.9M10.5 13.5c-1.7 3-3.9 4.2-6 3.3-1.3-.6-1.8-2-1.2-3.3 1-2.2 3.6-2.6 7.2-1.5" /></svg>
)

/** Gear outline with tip radius ro and root radius ri. top / root are the fractions of one tooth pitch that the tip and the root take. */
function gear(teeth: number, ro: number, ri: number, top = 0.42, root = 0.3): string {
  const step = (Math.PI * 2) / teeth
  const at = (r: number, a: number) => `${(12 + r * Math.sin(a)).toFixed(2)} ${(12 - r * Math.cos(a)).toFixed(2)}`
  let d = ''
  for (let i = 0; i < teeth; i++) {
    const a = i * step
    const t = (top * step) / 2, r = (root * step) / 2
    d += `${i ? 'L' : 'M'}${at(ro, a - t)}A${ro} ${ro} 0 0 1 ${at(ro, a + t)}L${at(ri, a + step / 2 - r)}A${ri} ${ri} 0 0 1 ${at(ri, a + step / 2 + r)}`
  }
  return d + 'Z'
}
const ring = (r: number) => `M${12 - r} 12a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`

const GEAR_OUTLINE = gear(8, 10, 7.6)
const GEAR_LION = gear(8, 10.6, 7.9, 0.4, 0.24) + ring(3.5)
const GEAR_YOSEMITE = gear(12, 10.6, 9, 0.46, 0.3) + ring(6.4)
const GEAR_SHAPE = gear(8, 10, 7.5, 0.5, 0.16)
// The iOS 5 Settings icon: a fine-toothed gear ring around a small gear
const GEAR_IOS = gear(18, 10.9, 9.7, 0.46, 0.34) + ring(7.9) + gear(10, 6.5, 5.2, 0.44, 0.3) + ring(2.3)
// A ring of round petals; HEART is cut out of its middle
const FLOWER = (() => {
  const n = 8, R = 8.2, r = 3.5
  const at = (i: number) => {
    const a = (i * Math.PI * 2) / n + Math.PI / n
    return `${(12 + R * Math.sin(a)).toFixed(2)} ${(12 - R * Math.cos(a)).toFixed(2)}`
  }
  let d = `M${at(0)}`
  for (let i = 1; i <= n; i++) d += `A${r} ${r} 0 0 1 ${at(i % n)}`
  return d + 'Z'
})()
const HEART = 'M12 16.1C7.9 13.2 7.6 10.3 9.2 9.2 10.4 8.4 11.6 9 12 10 12.4 9 13.6 8.4 14.8 9.2 16.4 10.3 16.1 13.2 12 16.1Z'

/** Each theme draws the Settings icon of its design era: Lion's solid gear (metal), Yosemite's flat gear ring (frosted), the SF Symbols gearshape (glass), the iOS 5 gear (skeuo), a flower (pink). */
export function SettingsIcon({ size = 18 }: { size?: number }) {
  const theme = document.documentElement.dataset.theme
  const svg = { width: size, height: size, viewBox: '0 0 24 24', className: 'settings-icon' }
  const line = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  if (theme === 'metal') {
    return <svg {...svg}><path d={GEAR_LION} fill="currentColor" fillRule="evenodd" /></svg>
  }
  if (theme === 'frosted') {
    return (
      <svg {...svg}>
        <path d={GEAR_YOSEMITE} fill="currentColor" fillRule="evenodd" />
        <circle cx="12" cy="12" r="2.3" fill="currentColor" />
        <path d="M12 5.8v4M12 14.2v4M5.8 12h4M14.2 12h4" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    )
  }
  if (theme === 'glass') {
    return <svg {...svg} {...line} strokeWidth={1.7}><path d={GEAR_SHAPE} /><circle cx="12" cy="12" r="3.1" /></svg>
  }
  if (theme === 'skeuo') {
    return <svg {...svg}><path d={GEAR_IOS} fill="currentColor" fillRule="evenodd" /></svg>
  }
  if (theme === 'pink') {
    return <svg {...svg}><path d={FLOWER + HEART} fill="currentColor" fillRule="evenodd" /></svg>
  }
  return <svg {...svg} {...line} strokeWidth={1.7}><path d={GEAR_OUTLINE} /><circle cx="12" cy="12" r="3" /></svg>
}

export function InfoIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className="info-icon">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5" />
      <circle cx="12" cy="7.8" r="0.6" fill="currentColor" />
    </svg>
  )
}

export function GaugeIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className="gauge-icon">
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M6.8 14.6l2.6-3.2 2.4 2.2 2.3-4.2 3.1 3.4" />
    </svg>
  )
}

export function ExpandIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4.5h5.5V10M19.5 4.5l-6.2 6.2M10 19.5H4.5V14M4.5 19.5l6.2-6.2" />
    </svg>
  )
}
