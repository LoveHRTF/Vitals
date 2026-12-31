// 界面风格：配置里的 theme 决定 <html data-theme>，各风格的颜色全部定义在 CSS 变量里
// （styles.css + themes/*.css）。canvas / uPlot 拿不到 CSS 变量，统一从这里读计算后的值。
// 按设计语言命名：metal 经典金属 · frosted 毛玻璃 · glass 液态玻璃 · skeuo 拟物 · pink 樱花粉
export const THEMES = ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink'] as const
export type Theme = (typeof THEMES)[number]

const STORAGE_KEY = 'vitals.theme'
const cache = new Map<string, string>()

function isTheme(value: unknown): value is Theme {
  return (THEMES as readonly string[]).includes(value as string)
}

/** 上次用的风格（index.html 的内联脚本在首帧前就按它设置了 data-theme，避免闪一下默认风格） */
export function storedTheme(): Theme {
  const current = document.documentElement.dataset.theme
  return isTheme(current) ? current : 'classic'
}

// 早先按系统版本起的名字；web（现代 Web）已删，回到默认风格
const RENAMED: Record<string, Theme> = { aqua: 'metal', macos27: 'glass', ios5: 'skeuo', web: 'classic' }

export function applyTheme(value: string | undefined): Theme {
  const name = RENAMED[value ?? ''] ?? value
  const theme = isTheme(name) ? name : 'classic'
  document.documentElement.dataset.theme = theme
  try { localStorage.setItem(STORAGE_KEY, theme) } catch { /* 隐私模式下存不了就算了 */ }
  resetThemeCache()
  return theme
}

// ---- 明暗模式 ----
// 配置里的 color_scheme：auto 跟随系统 / light / dark。实际用哪一套写在 <html data-scheme> 上，
// 各风格的样式按这个属性切换（不直接用 prefers-color-scheme，所以经局域网打开的网页也跟着桌面的设置走）。
export type ColorScheme = 'auto' | 'light' | 'dark'
const SCHEME_KEY = 'vitals.scheme'

export function systemScheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** 上次的设置（index.html 的内联脚本在首帧前按它设了 data-scheme） */
export function storedScheme(): ColorScheme {
  try {
    const value = localStorage.getItem(SCHEME_KEY)
    if (value === 'light' || value === 'dark') return value
  } catch { /* 隐私模式 */ }
  return 'auto'
}

/** 按设置和系统外观定下实际的明暗，写到 <html data-scheme>；返回实际值 */
export function applyScheme(value: string | undefined): 'light' | 'dark' {
  const setting: ColorScheme = value === 'light' || value === 'dark' ? value : 'auto'
  const scheme = setting === 'auto' ? systemScheme() : setting
  document.documentElement.dataset.scheme = scheme
  try { localStorage.setItem(SCHEME_KEY, setting) } catch { /* 隐私模式 */ }
  resetThemeCache()
  return scheme
}

/** 风格或系统深浅色变了之后，旧的计算值作废；顺带让手机浏览器的地址栏跟着页面底色走 */
export function resetThemeCache() {
  cache.clear()
  const bar = cssVar('--chrome', cssVar('--bg'))
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', bar))
}

export function cssVar(name: string, fallback = ''): string {
  let value = cache.get(name)
  if (value == null) {
    value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    cache.set(name, value)
  }
  return value || fallback
}

/** 数据序列色。各风格都写成 6 位十六进制，canvas 和 uPlot 可以直接用 */
export function palette() {
  return {
    green: cssVar('--green', '#10b981'),
    amber: cssVar('--amber', '#d97706'),
    blue: cssVar('--blue', '#3b82f6'),
    red: cssVar('--red', '#ef4444'),
    violet: cssVar('--violet', '#8b5cf6'),
    text2: cssVar('--text2', '#9aa0a6'),
    grid: cssVar('--grid', '#232529'),
    track: cssVar('--track', '#1c1e22'),
  }
}

/** 给颜色加透明度：#rrggbb、hsl(h s% l%)、rgb(r g b) 三种写法 */
export function alpha(color: string, a: number): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return color + Math.round(a * 255).toString(16).padStart(2, '0')
  }
  const fn = /^(hsl|rgb)\(([^/)]+)\)$/.exec(color)
  if (fn) return `${fn[1]}(${fn[2].trim()} / ${a})`
  return color
}

/** #rrggbb → 色相 / 饱和度（逐核心曲线按同一色相变亮度） */
export function hueSat(hex: string): { hue: number; sat: number } {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return { hue: 0, sat: 0 }
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  if (d === 0) return { hue: 0, sat: 0 }
  const l = (max + min) / 2
  const sat = d / (1 - Math.abs(2 * l - 1))
  const hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { hue: Math.round(hue * 60), sat: Math.round(sat * 100) }
}
