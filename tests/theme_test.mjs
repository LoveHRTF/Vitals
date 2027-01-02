// Themes: `theme` in the config selects the whole look. All six must switch, persist and recolour the charts, and the
// cards must not overflow at common widths. An unknown theme name is not written to the config, and the names from
// before the rename still work. The expanded view has only a close button in every theme. Each theme has its own
// settings icon and font. Pink has no pure white. A web page without the native menu (a phone or a browser on the
// LAN) follows the theme of the desktop without a reload.
import assert from 'node:assert/strict'
import { menuOnTop, settle, withUi } from './ui_fixture.mjs'

// A "fingerprint" for each theme: these computed styles must really change with the theme
const THEMES = {
  classic: { radius: '16px', valueFont: /apple-system|system-ui/i, green: '#10b981' },
  // Each font follows its era: Lion = Lucida Grande, Yosemite = Helvetica Neue, Liquid Glass = the system's SF Pro
  metal: { radius: '5px', valueFont: /^"?Lucida Grande/i, bodyFont: /^"?Lucida Grande/i, green: '#62c44e' },
  frosted: { radius: '8px', valueFont: /^"?Helvetica Neue/i, bodyFont: /^"?Helvetica Neue/i, green: '#4cd964' },
  glass: { radius: '24px', valueFont: /^-apple-system/i, bodyFont: /^-apple-system/i, green: '#30d158' },
  skeuo: { radius: '9px', valueFont: /^"?Helvetica Neue/i, bodyFont: /^"?Helvetica Neue/i, green: '#5fd068' },
  pink: { radius: '22px', valueFont: /^"?Fredoka/i, bodyFont: /^"?Fredoka/i, green: '#1fb894', scheme: 'light' },
}

const config = async page => (await page.request.get('/api/v1/config')).json()
const setTheme = (page, theme) => page.request.post('/api/v1/config', { data: { theme } })

async function fingerprint(page) {
  return page.evaluate(() => {
    const root = getComputedStyle(document.documentElement)
    const card = getComputedStyle(document.querySelector('.card[data-card="cpu"]'))
    const value = getComputedStyle(document.querySelector('.card[data-card="cpu"] .card-value'))
    return {
      theme: document.documentElement.dataset.theme,
      radius: card.borderRadius,
      valueFont: value.fontFamily,
      bodyFont: getComputedStyle(document.body).fontFamily,
      icon: [...document.querySelectorAll('.topbar .settings-icon path')].map(p => p.getAttribute('d')).join(' '),
      green: root.getPropertyValue('--green').trim(),
      line: document.querySelector('.card[data-card="cpu"] .spark-line')?.getAttribute('stroke'),
      scheme: root.colorScheme,
      // Luminance of the painted background and text (0 = black, 1 = white): shows that dark / light mode really changed.
      // The background is composited layer by layer from <html> up (a translucent card includes what is behind it)
      luma: (() => {
        const parse = c => { const [r, g, b, a = 1] = c.match(/[\d.]+/g).map(Number); return [r, g, b, a] }
        const luma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
        const painted = el => {
          const chain = []
          for (let node = el; node; node = node.parentElement) chain.unshift(node)
          let under = document.documentElement.dataset.scheme === 'dark' && root.colorScheme !== 'light' ? [0, 0, 0] : [255, 255, 255]
          for (const node of chain) {
            const [r, g, b, a] = parse(getComputedStyle(node).backgroundColor)
            under = [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)]
          }
          return luma(under)
        }
        return {
          page: painted(document.querySelector('.main')),
          card: painted(document.querySelector('.card[data-card="cpu"]')),
          text: luma(parse(value.color)),
        }
      })(),
    }
  })
}

// No row in a card may stick out of the card, and the page must not scroll sideways
async function overflow(page) {
  return page.evaluate(() => {
    const out = []
    for (const card of document.querySelectorAll('.card[data-card]')) {
      const box = card.getBoundingClientRect()
      const row = card.querySelector('.card-value')
      if (row && row.scrollWidth > row.clientWidth + 0.5) out.push(`${card.dataset.card}: value row`)
      for (const el of card.querySelectorAll('.card-head, .card-sub, .card-extra, .spark')) {
        const r = el.getBoundingClientRect()
        if (r.width && (r.right > box.right + 0.5 || r.left < box.left - 0.5)) out.push(`${card.dataset.card}: ${el.className}`)
      }
    }
    const doc = document.documentElement
    if (doc.scrollWidth > doc.clientWidth + 0.5) out.push('page scrolls sideways')
    return out
  })
}

await withUi(async page => {
  assert.equal((await config(page)).theme, 'classic', 'a fresh config starts on the classic theme')
  const icons = {}
  const menus = {}

  for (const [theme, want] of Object.entries(THEMES)) {
    await setTheme(page, theme)
    assert.equal((await config(page)).theme, theme)
    for (const scheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: 1180, height: 760 })
      await page.goto('/')
      await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
      // A test server that has just started has one sample for a second or two, and the line is briefly not drawn: wait for it
      let got = await fingerprint(page)
      for (let i = 0; i < 20 && !got.line; i++) { await page.waitForTimeout(200); got = await fingerprint(page) }
      assert.equal(got.theme, theme, `${theme}: <html data-theme>`)
      assert.equal(got.radius, want.radius, `${theme}: card corner radius`)
      assert.match(got.valueFont, want.valueFont, `${theme}: number font`)
      if (want.bodyFont) assert.match(got.bodyFont, want.bodyFont, `${theme}: body font`)
      icons[theme] = got.icon
      if (scheme === 'dark') assert.equal(got.green, want.green, `${theme}: series colour`)
      // The colour theme (Sakura Pink) has one palette and stays light under a dark system.
      // The other themes have a dark and a light palette and follow the system: dark background with light text, or the reverse
      if (want.scheme) assert.equal(got.scheme, want.scheme, `${theme}: colour scheme under ${scheme}`)
      const dark = (want.scheme ?? scheme) === 'dark'
      for (const surface of ['page', 'card']) {
        assert.ok(dark ? got.luma[surface] < 0.3 : got.luma[surface] > 0.7, `${theme} ${scheme}: ${surface} background luminance ${got.luma[surface].toFixed(2)}`)
      }
      assert.ok(dark ? got.luma.text > 0.75 : got.luma.text < 0.3, `${theme} ${scheme}: number colour luminance ${got.luma.text.toFixed(2)}`)
      assert.equal(got.line, 'var(--green)', 'card sparkline follows the theme colour')

      // The "⋯" card menu: in every theme and both schemes it is fully on top (no chart or other card covers it), is
      // readable, takes its look from the theme (all six differ), and closes on Esc
      {
        const cpu = page.locator('[data-card="cpu"]')
        await cpu.hover()
        await cpu.locator('.card-menu-btn').click()
        const pop = page.locator('.card-menu-pop')
        await pop.waitFor()
        await settle(page)
        assert.deepEqual(await menuOnTop(page), { covered: [], inView: true, whole: true, readable: true, parent: 'BODY' }, `${theme} ${scheme}: card menu`)
        assert.ok(await cpu.locator('.card-menu-btn.open').count(), `${theme} ${scheme}: the menu button stays lit while its menu is open`)
        const look = await pop.evaluate(el => {
          const style = getComputedStyle(el)
          const item = getComputedStyle(el.querySelector('button:not(.on)'))
          const luma = c => { const [r, g, b] = c.match(/[\d.]+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
          return { key: [style.borderRadius, style.backgroundColor, style.backgroundImage.slice(0, 40), style.boxShadow.slice(0, 60), item.fontFamily.slice(0, 20)].join('|'), text: luma(item.color), checked: el.querySelectorAll('button.on').length }
        })
        menus[`${theme} ${want.scheme ?? scheme}`] = look.key
        assert.ok(dark ? look.text > 0.6 : look.text < 0.45 || theme === 'skeuo', `${theme} ${scheme}: menu text luminance ${look.text.toFixed(2)}`)
        assert.equal(look.checked, 1, 'exactly one display mode is ticked')
        await page.keyboard.press('Escape')
        await pop.waitFor({ state: 'detached' })
      }

      for (const width of [1180, 905, 700, 390]) {
        await page.setViewportSize({ width, height: 800 })
        await page.waitForTimeout(150)
        assert.deepEqual(await overflow(page), [], `${theme} ${scheme} at ${width}px`)
      }
    }
  }

  // Intercept the gauge's resize notification as the native app does.
  await page.route('**/__panel/size/*', route => route.fulfill({ status: 204 }))
  // Only the native menu panel reveals AppKit. The gauge shares panel styles but keeps its wallpaper.
  for (const theme of ['glass', 'frosted']) {
    await setTheme(page, theme)
    for (const url of ['/', '/?app=1', '/?app=1&panel=1', '/?app=1&gauge=1']) {
      await page.goto(url)
      await page.locator('html[data-theme="' + theme + '"] .app .card').first().waitFor()
      const layers = await page.evaluate(() => [document.body, document.querySelector('.app')].map(el => {
        const style = getComputedStyle(el)
        return [style.backgroundImage, style.backgroundColor === 'rgba(0, 0, 0, 0)']
      }))
      if (url.includes('panel=1')) {
        assert.deepEqual(layers, [['none', true], ['none', true]], theme + ' ' + url)
      } else {
        assert.match(layers[1][0], /radial-gradient/, theme + ' ' + url)
        assert.equal(layers[1][1], false, theme + ' ' + url)
      }
    }
  }

  await page.unroute('**/__panel/size/*')

  // The menus of the six themes all differ (compared within one scheme)
  for (const scheme of ['dark', 'light']) {
    const looks = Object.entries(menus).filter(([k]) => k.endsWith(scheme)).map(([, v]) => v)
    assert.equal(new Set(looks).size, looks.length, `card menus differ between themes (${scheme})`)
  }

  // The expanded chart (uPlot / canvas) takes its colours from the current theme; they are not hard-coded
  await page.setViewportSize({ width: 1180, height: 760 })
  await page.emulateMedia({ colorScheme: 'dark' })
  for (const theme of ['classic', 'glass']) {
    await setTheme(page, theme)
    await page.goto('/')
    await page.locator('[data-card="cpu"] .card-value').click()
    await page.locator('.modal .u-over').first().waitFor()
    const legend = await page.locator('.modal .legend-row b').first().evaluate(el => el.style.color)
    const hex = THEMES[theme].green
    const rgb = `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
    assert.equal(legend, rgb, `${theme}: expanded chart series colour`)
    await page.locator('.modal .close-row .icon-btn').click()
    await page.locator('.modal').waitFor({ state: 'detached' })
  }

  // Each theme has its own settings icon (a gear or flower outline, not a ring of short strokes)
  assert.equal(new Set(Object.values(icons)).size, Object.keys(THEMES).length, 'each theme draws its own settings icon')
  for (const [theme, d] of Object.entries(icons)) assert.ok(d.length > 200, `${theme}: settings icon is a real gear outline`)

  // The expanded view cannot be minimised or zoomed: the title bar has only a close button in every theme
  for (const theme of Object.keys(THEMES)) {
    await setTheme(page, theme)
    await page.goto('/')
    await page.locator('[data-card="cpu"] .card-value').click()
    await page.locator('.modal .u-over').first().waitFor()
    assert.equal(await page.locator('.modal .close-row button').count(), 1, `${theme}: only the close button`)
    assert.equal(await page.locator('.win-min, .win-zoom, .win-btn').count(), 0, `${theme}: no minimise / zoom buttons`)
    if (theme === 'pink') {
      // Pink has no pure white: the background of each of these elements has a pink tint
      await page.locator('.modal').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
      const whites = await page.evaluate(() => {
        const white = c => /^rgba?\(255, 255, 255(, 1)?\)$/.test(c)
        const out = []
        for (const sel of ['body', '.app', '.topbar', '.card', '.modal', '.uplot-wrap', '.chip', '.time-presets button', '.time-presets button.active', '.icon-btn', '.modal .win-close']) {
          const el = document.querySelector(sel)
          if (!el) { out.push(sel + ' missing'); continue }
          const cs = getComputedStyle(el)
          if (white(cs.backgroundColor)) out.push(sel + ' background')
          if (white(cs.color)) out.push(sel + ' text')
        }
        return out
      })
      assert.deepEqual(whites, [], 'pink theme has no pure white')
    }
    await page.locator('.modal .win-close').click()
    await page.locator('.modal').waitFor({ state: 'detached' })
  }
  await page.locator('.topbar .icon-btn').last().click()
  await page.locator('.toggle').first().waitFor()
  assert.deepEqual(await page.evaluate(() => {
    const white = c => /^rgba?\(255, 255, 255(, 1)?\)$/.test(c)
    return ['.about-card', '.toggle .knob', '.about-card input', '.copy-row button']
      .filter(sel => { const el = document.querySelector(sel); return !el || white(getComputedStyle(el).backgroundColor) })
  }), [], 'pink settings page has no pure white')

  // A web page without the native menu: the desktop changes the theme (the API stands in for the menu here). The page
  // does not reload and gets no event; it follows through the config revision in the once-a-second snapshot
  await page.goto('/')
  await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  await setTheme(page, 'frosted')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'frosted', null, { timeout: 5000 })
  // A stale response arrives late (faked here: a config with a lower revision and the pink theme). It must not take the
  // UI back to the old theme, and the next snapshot starts another config fetch that ends on the theme the desktop chose
  await page.evaluate(() => {
    window.__seen = []
    new MutationObserver(() => window.__seen.push(document.documentElement.dataset.theme))
      .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  })
  const current = await config(page)
  let stale = 0
  await page.route('**/api/v1/config', route => (route.request().method() === 'GET' && stale++ === 0
    ? route.fulfill({ json: { ...current, theme: 'pink', rev: current.rev - 1 } })
    : route.continue()))
  await setTheme(page, 'metal')
  await page.evaluate(() => window.dispatchEvent(new Event('vitals-config')))
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'metal', null, { timeout: 6000 })
  await page.unroute('**/api/v1/config')
  assert.ok(stale > 0, 'the stale response was delivered')
  assert.deepEqual(await page.evaluate(() => window.__seen), ['metal'], 'a stale config response never shows through')
  assert.ok((await config(page)).rev > current.rev, 'saving bumps the config revision')

  // After a change in the native menu only an event is sent; the page changes theme without a reload
  await setTheme(page, 'skeuo')
  await page.evaluate(() => window.dispatchEvent(new Event('vitals-config')))
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'skeuo')
  await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  assert.equal((await fingerprint(page)).radius, '9px', 'live switch restyles the cards')

  // The last theme is remembered in the browser and applied before the first frame (no flash of the default theme)
  await page.reload()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'skeuo')

  await setTheme(page, 'windows-xp')
  assert.equal((await config(page)).theme, 'skeuo', 'unknown theme names are ignored')

  await setTheme(page, 'web')
  assert.equal((await config(page)).theme, 'classic', 'the removed "web" theme falls back to classic')

  // The names from before the rename (after OS versions) still work, and the new name is what is saved
  await setTheme(page, 'aqua')
  assert.equal((await config(page)).theme, 'metal', 'the old name "aqua" maps to metal')
  await setTheme(page, 'macos27')
  assert.equal((await config(page)).theme, 'glass', 'the old name "macos27" maps to glass')

  await setTheme(page, 'ios5')
  assert.equal((await config(page)).theme, 'skeuo', '"ios5" maps to skeuo')

  // Colour scheme: follows the system by default; set to light or dark, that one is used whatever the system says
  const setScheme = color_scheme => page.request.post('/api/v1/config', { data: { color_scheme } })
  assert.equal((await config(page)).color_scheme, 'auto', 'a fresh config follows the system appearance')
  for (const theme of ['classic', 'metal', 'frosted', 'glass', 'skeuo']) {
    await setTheme(page, theme)
    for (const [system, setting, want] of [['dark', 'light', 'light'], ['light', 'dark', 'dark'], ['dark', 'auto', 'dark'], ['light', 'auto', 'light']]) {
      await setScheme(setting)
      await page.emulateMedia({ colorScheme: system })
      await page.goto('/')
      await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
      const got = await fingerprint(page)
      const label = `${theme}: system ${system}, setting ${setting}`
      assert.equal(await page.evaluate(() => document.documentElement.dataset.scheme), want, `${label}: <html data-scheme>`)
      for (const surface of ['page', 'card']) {
        assert.ok(want === 'dark' ? got.luma[surface] < 0.3 : got.luma[surface] > 0.7, `${label}: ${surface} luminance ${got.luma[surface].toFixed(2)}`)
      }
      assert.ok(want === 'dark' ? got.luma.text > 0.75 : got.luma.text < 0.3, `${label}: number colour luminance ${got.luma.text.toFixed(2)}`)
    }
  }
  await setTheme(page, 'pink')
  await setScheme('dark')
  await page.goto('/')
  await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  assert.ok((await fingerprint(page)).luma.page > 0.7, 'pink stays light when the setting is dark')
  await setScheme('sepia')
  assert.equal((await config(page)).color_scheme, 'dark', 'unknown colour scheme values are ignored')

  // The switch in Settings: with "follow system" off, a light / dark choice appears and applies at once, without a reload
  await setTheme(page, 'glass')
  await setScheme('auto')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await page.locator('[data-card="cpu"] .spark-line').first().waitFor()
  await page.locator('.topbar > .icon-btn:not(.gauge-btn)').click()
  const appearance = page.locator('[data-section="appearance"]')
  const follow = appearance.locator('.switch-row').first().locator('.toggle')
  assert.equal(await follow.getAttribute('aria-pressed'), 'true')
  assert.equal(await appearance.locator('.seg').count(), 0, 'no light / dark choice while following the system')
  const saved = () => page.waitForResponse(r => r.url().endsWith('/config') && r.request().method() === 'POST')
  let done = saved()
  await follow.click()
  await done
  assert.equal((await config(page)).color_scheme, 'dark', 'turning "follow system" off keeps what is on screen')
  const seg = appearance.locator('.seg button')
  // The POST response can arrive before React commits the new controls.
  await seg.first().waitFor({ state: 'visible' })
  assert.equal(await seg.count(), 2)
  done = saved()
  await seg.first().click()
  await done
  assert.equal((await config(page)).color_scheme, 'light')
  await page.waitForFunction(() => document.documentElement.dataset.scheme === 'light')
  assert.ok(await page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.querySelector('.about-card')).color.match(/[\d.]+/g).map(Number)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.3
  }), 'the page turns light without a reload')
  done = saved()
  await follow.click()
  await done
  assert.equal((await config(page)).color_scheme, 'auto')
  await page.waitForFunction(() => document.documentElement.dataset.scheme === 'dark')

  await setTheme(page, 'classic')
})
console.log('Themes passed')
