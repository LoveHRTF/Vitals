// 极简内联 SVG 图标（18px，stroke 风格）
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
export const IconGear = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><circle cx="12" cy="12" r="3" /><path d="M12 2v2.5M12 19.5V22M22 12h-2.5M4.5 12H2M19.07 4.93l-1.77 1.77M6.7 17.3l-1.77 1.77M19.07 19.07l-1.77-1.77M6.7 6.7 4.93 4.93" /></svg>
)
export const IconHub = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><rect x="3" y="4" width="7" height="7" rx="1.5" /><rect x="14" y="4" width="7" height="7" rx="1.5" /><rect x="8.5" y="14" width="7" height="7" rx="1.5" /><path d="M6.5 11v3h11v-3M12 14v-3" /></svg>
)
export const IconEvents = ({ size = 18, color = "currentColor" }: P) => (
  <svg {...base(size, color)}><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="3.5" cy="6" r="1" fill={color} /><circle cx="3.5" cy="12" r="1" fill={color} /><circle cx="3.5" cy="18" r="1" fill={color} /></svg>
)