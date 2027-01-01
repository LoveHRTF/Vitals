// Generates every Vitals icon:
//
//   node scripts/make-icons.mjs [--sheet <contact-sheet.png>]
//
// Output (all in app/icons/):
//   dock/<theme>-<dark|light>.png  512×512 Dock icon for each theme (Sakura Pink has one palette)
//   tray-icon.png                  44×44 menu bar template icon (black + alpha; macOS tints it)
//   icon.png / 32x32.png / 128x128.png / 128x128@2x.png / icon.icns
//                                  static icons in the app bundle (= default theme, dark)
//
// The Dock icons and the menu bar icon share one ECG line (PULSE below). A theme changes only the
// material (plate, rim, gloss), not the shape of the line.
//
// The icons are drawn as SVG and rendered to transparent PNG with Playwright (Chromium) from
// web/node_modules. The layout follows the macOS app icon grid: a 1024 canvas with an 824×824
// rounded square in the middle, a transparent margin and a soft drop shadow.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ICONS = join(ROOT, 'app', 'icons')
const { chromium } = createRequire(join(ROOT, 'web', 'package.json'))('playwright')

// ECG line: flat → spike up → deep dip → small rebound → flat. Coordinates are on the 1024 canvas, centred vertically on 512.
const PULSE = [[226, 520], [384, 520], [446, 306], [532, 722], [606, 428], [650, 520], [798, 520]]

/** Path of the line, scaled about the canvas centre and then moved to (cx, cy). */
function pulsePath(scale = 1, cx = 512, cy = 512) {
  return PULSE.map(([x, y], i) => `${i ? 'L' : 'M'} ${(cx + (x - 512) * scale).toFixed(1)} ${(cy + (y - 514) * scale).toFixed(1)}`).join(' ')
}

/** Rounded square as a superellipse; n≈5 is close to the continuous-curvature corners of system icons. half = half the side. */
function squircle(half = 412, cx = 512, cy = 512, n = 5) {
  const pts = []
  for (let i = 0; i < 360; i++) {
    const a = (i / 360) * Math.PI * 2
    const c = Math.cos(a), s = Math.sin(a)
    pts.push(`${(cx + half * Math.sign(c) * Math.abs(c) ** (2 / n)).toFixed(1)} ${(cy + half * Math.sign(s) * Math.abs(s) ** (2 / n)).toFixed(1)}`)
  }
  return `M ${pts.join(' L ')} Z`
}

const BODY = squircle()

/** Heart (Sakura Pink). Centre (cx, cy); s = size factor. */
function heart(cx, cy, s) {
  const p = (x, y) => `${(cx + x * s).toFixed(1)} ${(cy + y * s).toFixed(1)}`
  return `M ${p(0, 92)} C ${p(-36, 62)} ${p(-104, 16)} ${p(-104, -36)} C ${p(-104, -76)} ${p(-74, -100)} ${p(-44, -100)} C ${p(-24, -100)} ${p(-8, -90)} ${p(0, -74)} C ${p(8, -90)} ${p(24, -100)} ${p(44, -100)} C ${p(74, -100)} ${p(104, -76)} ${p(104, -36)} C ${p(104, 16)} ${p(36, 62)} ${p(0, 92)} Z`
}

/** A whole icon: defs + plate with drop shadow + content clipped to the plate + unclipped foreground. */
function icon({ defs = '', body, inside = '', over = '', shadow = 0.3 }) {
  return `
  <defs>
    <clipPath id="clip"><path d="${BODY}"/></clipPath>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="150%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#000" flood-opacity="${shadow}"/>
    </filter>
    ${defs}
  </defs>
  <g filter="url(#drop)"><path d="${BODY}" fill="${body}"/></g>
  <g clip-path="url(#clip)">${inside}</g>
  ${over}`
}

const pulse = (attrs, scale, cx, cy) => `<path d="${pulsePath(scale, cx, cy)}" fill="none" stroke-linecap="round" stroke-linejoin="round" ${attrs}/>`

/** Rim just inside the plate: a stroke along the outline with its outer half clipped away. */
const rim = (stroke, width, extra = '') => `<path d="${BODY}" fill="none" stroke="${stroke}" stroke-width="${width * 2}" ${extra}/>`

// Default: dark card + chart grid + green curve, like a card in the UI
function classic(dark) {
  const c = dark
    ? { top: '#23262b', bottom: '#101113', rim: '#33373d', grid: '#2a2d32', hi: 0.07 }
    : { top: '#ffffff', bottom: '#eceef1', rim: '#d5d8dc', grid: '#e3e6e9', hi: 0.9 }
  const green = dark ? '#10b981' : '#0fae79'
  const grid = [326, 450, 574, 698].map((y) => `<line x1="100" x2="924" y1="${y}" y2="${y}" stroke="${c.grid}" stroke-width="5" stroke-dasharray="14 18"/>`).join('')
  return icon({
    defs: `
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.top}"/><stop offset="1" stop-color="${c.bottom}"/></linearGradient>
      <linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0.3" stop-color="${green}" stop-opacity="${dark ? 0.26 : 0.2}"/><stop offset="1" stop-color="${green}" stop-opacity="0"/></linearGradient>
      <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="22"/></filter>`,
    body: 'url(#bg)',
    inside: `
      ${grid}
      <path d="${pulsePath()} L 924 520 L 924 924 L 100 924 L 100 520 Z" fill="url(#area)"/>
      <line x1="100" x2="924" y1="518" y2="518" stroke="${green}" stroke-width="10" opacity="0.4"/>
      ${dark ? pulse(`stroke="${green}" stroke-width="70" opacity="0.4" filter="url(#glow)"`) : ''}
      ${pulse(`stroke="${green}" stroke-width="50"`)}
      ${rim(c.rim, 5)}
      <path d="${BODY}" fill="none" stroke="#fff" stroke-opacity="${c.hi}" stroke-width="6" transform="translate(0 5)" clip-path="url(#clip)"/>`,
  })
}

// Classic Metal: a machined aluminium dial, as on the volume knobs of iOS 6. A plate brushed in straight lines
// holds a disc brushed in concentric circles; the line is engraved in the disc and lit green.
function metal(dark) {
  const m = dark
    ? { top: '#74747a', mid: '#4d4d52', bottom: '#2c2c30', edge: '#0c0c0d', hi: 0.34, lo: 0.5,
        cone: '#c9ccd0, #6a6d72 9%, #2f3135 18%, #6a6d72 27%, #c9ccd0 36%, #6a6d72 45%, #2f3135 52%, #6a6d72 60%, #c9ccd0 70%, #6a6d72 79%, #2f3135 87%, #6a6d72 94%, #c9ccd0',
        well: '#050506', wellHi: 0.22, discEdge: '#0a0a0b', discHi: 0.5, groove: '#060707', grooveHi: 0.3 }
    : { top: '#f4f4f4', mid: '#cfcfcf', bottom: '#9d9d9d', edge: '#5c5c5c', hi: 0.95, lo: 0.3,
        cone: '#fdfdfd, #c2c5c9 9%, #8e9297 18%, #c2c5c9 27%, #fdfdfd 36%, #c2c5c9 45%, #8e9297 52%, #c2c5c9 60%, #fdfdfd 70%, #c2c5c9 79%, #8e9297 87%, #c2c5c9 94%, #fdfdfd',
        well: '#3c3d40', wellHi: 0.9, discEdge: '#55575b', discHi: 0.95, groove: '#1b1d20', grooveHi: 0.85 }
  const R = 322
  // SVG has no conic gradient, so the disc is an HTML box. The rings are 6 units apart: fine at Dock size, no moiré.
  const disc = `<foreignObject x="${512 - R}" y="${512 - R}" width="${R * 2}" height="${R * 2}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${R * 2}px;height:${R * 2}px;border-radius:50%;background:repeating-radial-gradient(circle, rgba(255,255,255,0.2) 0 2px, rgba(0,0,0,0.13) 2px 4px, rgba(255,255,255,0) 4px 6px), conic-gradient(from 20deg, ${m.cone})"></div></foreignObject>`
  return icon({
    defs: `
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${m.top}"/><stop offset="0.5" stop-color="${m.mid}"/><stop offset="1" stop-color="${m.bottom}"/></linearGradient>
      <radialGradient id="dome" cx="0.5" cy="0.3" r="0.8"><stop offset="0" stop-color="#fff" stop-opacity="${dark ? 0.1 : 0.28}"/><stop offset="0.6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${dark ? 0.3 : 0.14}"/></radialGradient>
      <filter id="grain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.012 0.9" numOctaves="2" seed="7" result="n"/>
        <feColorMatrix in="n" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.55 -0.12"/>
      </filter>
      <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="9"/></filter>`,
    body: 'url(#bg)',
    inside: `
      <rect x="100" y="100" width="824" height="824" filter="url(#grain)" opacity="${dark ? 0.5 : 0.34}"/>
      ${rim(m.edge, 4, `stroke-opacity="0.7"`)}
      <path d="${BODY}" fill="none" stroke="#fff" stroke-opacity="${m.hi}" stroke-width="8" transform="translate(0 8)"/>
      <path d="${BODY}" fill="none" stroke="#000" stroke-opacity="${m.lo}" stroke-width="8" transform="translate(0 -7)"/>
      <circle cx="512" cy="518" r="${R + 16}" fill="#fff" fill-opacity="${m.wellHi}"/>
      <circle cx="512" cy="512" r="${R + 14}" fill="${m.well}"/>
      ${disc}
      <circle cx="512" cy="512" r="${R}" fill="url(#dome)"/>
      <circle cx="512" cy="512" r="${R - 3}" fill="none" stroke="${m.discEdge}" stroke-width="6" stroke-opacity="0.75"/>
      <circle cx="512" cy="515" r="${R - 9}" fill="none" stroke="#fff" stroke-width="5" stroke-opacity="${m.discHi}"/>
      ${pulse(`stroke="#fff" stroke-width="54" stroke-opacity="${m.grooveHi}"`, 0.82, 512, 518)}
      ${pulse(`stroke="${m.groove}" stroke-width="52"`, 0.82)}
      ${pulse('stroke="#3dff7a" stroke-width="32" opacity="0.55" filter="url(#glow)"', 0.82)}
      ${pulse('stroke="#62f08c" stroke-width="22"', 0.82)}`,
  })
}

// Frosted Glass: Yosemite. Soft colour blobs under a translucent frosted sheet, with a thin line
function frosted(dark) {
  const tint = dark ? 'rgba(34,34,37,0.62)' : 'rgba(255,255,255,0.6)'
  const line = dark ? '#3ea0ff' : '#007aff'
  const blobs = dark
    ? [['#5e3fd6', 250, 260, 330], ['#0a7aff', 790, 300, 340], ['#ff375f', 300, 820, 300], ['#1fa56a', 800, 800, 300]]
    : [['#ff9fc4', 250, 250, 340], ['#7fc4ff', 800, 280, 350], ['#ffd27a', 280, 830, 310], ['#9be7b0', 800, 800, 310]]
  return icon({
    defs: `
      <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="110"/></filter>
      <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${dark ? 0.1 : 0.5}"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
    body: dark ? '#2a2a2e' : '#f4f4f6',
    inside: `
      <g filter="url(#blur)">${blobs.map(([c, x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`).join('')}</g>
      <rect x="100" y="100" width="824" height="824" fill="${tint}"/>
      <rect x="100" y="100" width="824" height="824" fill="url(#sheen)"/>
      <line x1="100" x2="924" y1="518" y2="518" stroke="${line}" stroke-width="10" opacity="0.22"/>
      ${pulse(`stroke="${line}" stroke-width="34"`)}
      ${rim(dark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.14)', 4)}`,
  })
}

// Liquid Glass: light = a milky glass tube on system blue; dark = a glowing blue tube on near-black. Highlight rim
function glass(dark) {
  const bg = dark ? ['#34343a', '#0d0d0f'] : ['#63c8ff', '#0a6cff']
  const tube = dark ? ['#8fdcff', '#0a84ff'] : ['#ffffff', '#d6ecff']
  return icon({
    defs: `
      <linearGradient id="bg" x1="0.2" y1="0" x2="0.8" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></linearGradient>
      <linearGradient id="tube" x1="0" y1="0" x2="0" y2="1" gradientUnits="userSpaceOnUse"><stop offset="0.3" stop-color="${tube[0]}"/><stop offset="0.72" stop-color="${tube[1]}"/></linearGradient>
      <linearGradient id="rimA" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.85"/><stop offset="0.4" stop-color="#fff" stop-opacity="0.05"/><stop offset="0.7" stop-color="#fff" stop-opacity="0.05"/><stop offset="1" stop-color="#fff" stop-opacity="0.5"/></linearGradient>
      <radialGradient id="spot" cx="0.3" cy="0.12" r="0.75"><stop offset="0" stop-color="#fff" stop-opacity="${dark ? 0.16 : 0.42}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="20"/></filter>
      <filter id="hair" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="2.5"/></filter>`,
    body: 'url(#bg)',
    inside: `
      <rect x="100" y="100" width="824" height="824" fill="url(#spot)"/>
      <path d="${squircle(330)}" fill="#fff" fill-opacity="${dark ? 0.05 : 0.13}" stroke="#fff" stroke-opacity="${dark ? 0.14 : 0.32}" stroke-width="4"/>
      ${pulse(`stroke="${dark ? '#0a84ff' : '#003a9c'}" stroke-width="64" opacity="${dark ? 0.55 : 0.35}" filter="url(#soft)"`, 1, 512, 536)}
      ${pulse('stroke="url(#tube)" stroke-width="58"')}
      ${pulse('stroke="#fff" stroke-width="10" stroke-opacity="0.8" filter="url(#hair)"', 1, 512, 497)}
      ${rim('url(#rimA)', 7)}`,
  })
}

// Skeuomorphic: an iOS 5 icon. Rich gradient, curved gloss on the top half, bevel; the white curve casts a shadow
function skeuo(dark) {
  const bg = dark ? ['#5a5f66', '#22252a', '#050607'] : ['#7fc0ff', '#2f7fe6', '#0f47b0']
  const line = dark ? ['#b6ffbf', '#35d058'] : ['#ffffff', '#dbe9ff']
  return icon({
    defs: `
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="0.5" stop-color="${bg[1]}"/><stop offset="1" stop-color="${bg[2]}"/></linearGradient>
      <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.62"/><stop offset="1" stop-color="#fff" stop-opacity="0.12"/></linearGradient>
      <linearGradient id="line" x1="0" y1="0" x2="0" y2="1" gradientUnits="userSpaceOnUse"><stop offset="0.3" stop-color="${line[0]}"/><stop offset="0.72" stop-color="${line[1]}"/></linearGradient>
      <radialGradient id="floor" cx="0.5" cy="1.05" r="0.7"><stop offset="0" stop-color="#fff" stop-opacity="${dark ? 0.14 : 0.3}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <filter id="press" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="9" flood-color="#000" flood-opacity="${dark ? 0.8 : 0.45}"/></filter>
      <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="20"/></filter>`,
    body: 'url(#bg)',
    shadow: 0.4,
    inside: `
      <rect x="100" y="100" width="824" height="824" fill="url(#floor)"/>
      ${dark ? [372, 512, 652].map((v) => `<line x1="100" x2="924" y1="${v}" y2="${v}" stroke="#fff" stroke-opacity="0.07" stroke-width="4"/><line y1="100" y2="924" x1="${v}" x2="${v}" stroke="#fff" stroke-opacity="0.07" stroke-width="4"/>`).join('') : ''}
      ${dark ? pulse('stroke="#35d058" stroke-width="70" opacity="0.5" filter="url(#glow)"') : ''}
      <g filter="url(#press)">${pulse('stroke="url(#line)" stroke-width="56"')}</g>
      <path d="M 60 60 H 964 V 452 C 760 560 264 560 60 452 Z" fill="url(#shine)"/>
      ${rim('#000', 5, 'stroke-opacity="0.55"')}
      <path d="${BODY}" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="8" transform="translate(0 9)"/>
      <path d="${BODY}" fill="none" stroke="#000" stroke-opacity="0.4" stroke-width="10" transform="translate(0 -8)"/>`,
  })
}


// Sakura Pink: pink polka-dot plate with a cream sticker heart (a solid "thickness" below it) and a pink line in the heart. No pure white
function pink() {
  return icon({
    defs: `
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd3e2"/><stop offset="1" stop-color="#ff93ba"/></linearGradient>
      <pattern id="polka" x="100" y="100" width="137.33" height="137.33" patternUnits="userSpaceOnUse">
        <circle cx="34" cy="34" r="17" fill="#fff3f8" opacity="0.5"/><circle cx="103" cy="103" r="17" fill="#fff3f8" opacity="0.5"/>
      </pattern>
      <linearGradient id="cream" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff8fb"/><stop offset="1" stop-color="#ffe6ef"/></linearGradient>`,
    body: 'url(#bg)',
    shadow: 0.26,
    inside: `
      <rect x="100" y="100" width="824" height="824" fill="url(#polka)"/>
      <path d="${heart(512, 566, 3.02)}" fill="#e8457f"/>
      <path d="${heart(512, 534, 3.02)}" fill="url(#cream)" stroke="#ff5c9a" stroke-width="22" stroke-linejoin="round"/>
      <path d="M 300 330 C 322 282 366 262 410 268" fill="none" stroke="#fffafc" stroke-width="20" stroke-linecap="round" opacity="0.9"/>
      ${pulse('stroke="#ff5c9a" stroke-width="42"', 0.74, 512, 506)}
      ${rim('#ff7fae', 7)}
      <path d="${BODY}" fill="none" stroke="#fff3f8" stroke-opacity="0.7" stroke-width="8" transform="translate(0 8)"/>`,
  })
}

const DOCK = {
  'classic-dark': classic(true), 'classic-light': classic(false),
  'metal-dark': metal(true), 'metal-light': metal(false),
  'frosted-dark': frosted(true), 'frosted-light': frosted(false),
  'glass-dark': glass(true), 'glass-light': glass(false),
  'skeuo-dark': skeuo(true), 'skeuo-light': skeuo(false),
  'pink-light': pink(),
}

// Menu bar template icon: the same line across the 44×44 width (2px margin on each side). Black and alpha only
const TRAY = `<path d="${pulsePath(40 / 572, 22, 22)}" fill="none" stroke="#000" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`
const TRAY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44">${TRAY}</svg>`

const svgDoc = (inner, size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">${inner}</svg>`

const browser = await chromium.launch()
const context = await browser.newContext({ deviceScaleFactor: 1 })
const page = await context.newPage()

async function render(svg, size, path) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`)
  await page.screenshot({ path, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } })
}

mkdirSync(join(ICONS, 'dock'), { recursive: true })
for (const [name, inner] of Object.entries(DOCK)) await render(svgDoc(inner, 512), 512, join(ICONS, 'dock', `${name}.png`))
await render(TRAY_SVG, 44, join(ICONS, 'tray-icon.png'))

// Bundle icons = default theme, dark. The small sizes are rendered from the vector, not scaled down
const bundle = DOCK['classic-dark']
await render(svgDoc(bundle, 1024), 1024, join(ICONS, 'icon.png'))
await render(svgDoc(bundle, 32), 32, join(ICONS, '32x32.png'))
await render(svgDoc(bundle, 128), 128, join(ICONS, '128x128.png'))
await render(svgDoc(bundle, 256), 256, join(ICONS, '128x128@2x.png'))

const work = mkdtempSync(join(process.env.VITALS_ICON_TMP || tmpdir(), 'vitals-iconset-'))
const iconset = join(work, 'icon.iconset')
mkdirSync(iconset)
for (const [file, size] of [
  ['icon_16x16', 16], ['icon_16x16@2x', 32], ['icon_32x32', 32], ['icon_32x32@2x', 64], ['icon_128x128', 128],
  ['icon_128x128@2x', 256], ['icon_256x256', 256], ['icon_256x256@2x', 512], ['icon_512x512', 512], ['icon_512x512@2x', 1024],
]) await render(svgDoc(bundle, size), size, join(iconset, `${file}.png`))
execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(ICONS, 'icon.icns')])
rmSync(work, { recursive: true, force: true })

// Optional contact sheet: every Dock icon at Dock size on a light and a dark background, plus the menu bar icon at 1x / 2x
const sheetAt = process.argv.indexOf('--sheet')
if (sheetAt > 0 && process.argv[sheetAt + 1]) {
  // Built from the rendered PNGs: with several inline SVGs, the same gradient / filter ids in different icons would clash
  const png = (name) => `data:image/png;base64,${readFileSync(join(ICONS, 'dock', `${name}.png`)).toString('base64')}`
  const cell = (name) => `<figure><img width="128" height="128" src="${png(name)}"><figcaption>${name}</figcaption></figure>`
  const row = (bg, fg) => `<section style="background:${bg};color:${fg}">${Object.keys(DOCK).map(cell).join('')}</section>`
  const tray = (bg, invert) => `<span class="bar" style="background:${bg}">
    <svg width="22" height="22" viewBox="0 0 44 44" style="filter:${invert ? 'invert(1)' : 'none'}">${TRAY}</svg>
    <svg width="44" height="44" viewBox="0 0 44 44" style="filter:${invert ? 'invert(1)' : 'none'}">${TRAY}</svg>
    <svg width="88" height="88" viewBox="0 0 44 44" style="filter:${invert ? 'invert(1)' : 'none'}">${TRAY}</svg></span>`
  await page.setViewportSize({ width: 1100, height: 860 })
  await page.setContent(`<!doctype html><style>
    body{margin:0;font:11px -apple-system,sans-serif} section{display:flex;flex-wrap:wrap;gap:10px 6px;padding:18px}
    figure{margin:0;text-align:center;width:146px} figcaption{opacity:.7;margin-top:2px}
    .bars{display:flex;gap:20px;padding:18px;background:#888} .bar{display:inline-flex;align-items:center;gap:18px;padding:8px 18px;border-radius:8px}
  </style>${row('#e9e6e1', '#222')}${row('#1d2733', '#ddd')}<div class="bars">${tray('#e8e8ea', false)}${tray('#1c1c1f', true)}</div>`)
  await page.screenshot({ path: process.argv[sheetAt + 1], fullPage: true })
}

await browser.close()

for (const f of [...Object.keys(DOCK).map((n) => `dock/${n}.png`), 'tray-icon.png', 'icon.png', '32x32.png', '128x128.png', '128x128@2x.png', 'icon.icns']) {
  console.log(`${String(Math.round(statSync(join(ICONS, f)).size / 1024)).padStart(5)} KB  app/icons/${f}`)
}
