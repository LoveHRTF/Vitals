// The config's theme sets <html data-theme>; each theme defines its colors as CSS variables
// (styles.css + themes/*.css). canvas and uPlot cannot use CSS variables, so they read the
// computed values from here.
export const THEMES = ['classic', 'metal', 'frosted', 'glass', 'skeuo', 'pink'] as const
export type Theme = (typeof THEMES)[number]

import { THEME_CSS } from './themeCss'

const STORAGE_KEY = 'vitals.theme'
const cache = new Map<string, string>()

function isTheme(value: unknown): value is Theme {
  return (THEMES as readonly string[]).includes(value as string)
}

/** The theme used last time. The inline script in index.html sets data-theme before the first paint, so the default theme does not flash. */
export function storedTheme(): Theme {
  const current = document.documentElement.dataset.theme
  return isTheme(current) ? current : 'classic'
}

// Old theme names that a saved config can still hold
const RENAMED: Record<string, Theme> = { aqua: 'metal', macos27: 'glass', ios5: 'skeuo', web: 'classic' }

export function applyTheme(value: string | undefined): Theme {
  const name = RENAMED[value ?? ''] ?? value
  const theme = isTheme(name) ? name : 'classic'
  document.documentElement.dataset.theme = theme
  try { localStorage.setItem(STORAGE_KEY, theme) } catch { /* storage can fail in private mode */ }
  resetThemeCache()
  return theme
}

let themeLoads = 0

/**
 * Switches the theme: loads its stylesheet, then applies it and removes the previous theme's stylesheet.
 * Every theme rule is scoped to its data-theme value, so the new sheet changes nothing until the switch.
 * Resolves with the theme that is active afterwards (the old one when the sheet cannot be loaded).
 */
export function loadTheme(value: string | undefined): Promise<Theme> {
  const name = RENAMED[value ?? ''] ?? value
  const theme = isTheme(name) ? name : 'classic'
  const old = [...document.querySelectorAll<HTMLLinkElement>('link[data-theme-css]')]
  const turn = ++themeLoads
  if (old.length && old.every((link) => link.dataset.themeCss === theme)) return Promise.resolve(applyTheme(theme))
  const links = THEME_CSS[theme].map((href) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.dataset.themeCss = theme
    link.href = href
    return link
  })
  const loaded = Promise.all(links.map((link) => new Promise<boolean>((done) => {
    link.onload = () => done(true)
    link.onerror = () => done(false)
  })))
  document.head.append(...links)
  return loaded.then((results) => {
    // A later switch has started, or the sheet did not arrive: keep what is there
    if (turn !== themeLoads || results.includes(false)) {
      links.forEach((link) => link.remove())
      return storedTheme()
    }
    applyTheme(theme)
    old.forEach((link) => link.remove())
    return theme
  })
}

// Color scheme. The resolved value of color_scheme goes on <html data-scheme> and the theme CSS
// switches on that attribute, not on prefers-color-scheme, so a page opened over the LAN
// follows the setting made on the Mac.
export type ColorScheme = 'auto' | 'light' | 'dark'
const SCHEME_KEY = 'vitals.scheme'

export function systemScheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** The setting used last time; the inline script in index.html applies it before the first paint. */
export function storedScheme(): ColorScheme {
  try {
    const value = localStorage.getItem(SCHEME_KEY)
    if (value === 'light' || value === 'dark') return value
  } catch { /* private mode */ }
  return 'auto'
}

/** Resolves the setting against the system appearance, writes <html data-scheme> and returns the result. */
export function applyScheme(value: string | undefined): 'light' | 'dark' {
  const setting: ColorScheme = value === 'light' || value === 'dark' ? value : 'auto'
  const scheme = setting === 'auto' ? systemScheme() : setting
  document.documentElement.dataset.scheme = scheme
  try { localStorage.setItem(SCHEME_KEY, setting) } catch { /* private mode */ }
  resetThemeCache()
  return scheme
}

/** Drops the computed values after a theme or scheme change, and gives the mobile browser's address bar the page color. */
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

/** Series colors. Every theme writes them as 6-digit hex, which canvas and uPlot can use directly. */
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

/** Adds an alpha to a color written as #rrggbb, hsl(h s% l%) or rgb(r g b). */
export function alpha(color: string, a: number): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return color + Math.round(a * 255).toString(16).padStart(2, '0')
  }
  const fn = /^(hsl|rgb)\(([^/)]+)\)$/.exec(color)
  if (fn) return `${fn[1]}(${fn[2].trim()} / ${a})`
  return color
}

/** #rrggbb → hue and saturation. Per-core lines vary the lightness on one hue. */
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
