import assert from 'node:assert/strict'
import { withUi } from './ui_fixture.mjs'

const languages = [
  ['en', 'Settings', 'This Mac', 'Unified memory', 'Export CSV', 'Sign in'],
  ['es', 'Ajustes', 'Este Mac', 'Memoria unificada', 'Exportar CSV', 'Iniciar sesión'],
  ['fr', 'Réglages', 'Ce Mac', 'Mémoire unifiée', 'Exporter en CSV', 'Se connecter'],
  ['ja', '設定', 'この Mac', 'ユニファイドメモリ', 'CSV を書き出す', 'サインイン'],
  ['ko', '설정', '이 Mac', '통합 메모리', 'CSV 내보내기', '로그인'],
  ['zh', '设置', '本机配置', '统一内存', '导出 CSV', '登录'],
  ['zh-Hant', '設定', '這台 Mac', '統一記憶體', '匯出 CSV', '登入'],
]

await withUi(async (page, { baseURL, browser }) => {
  // Keep an expanded chart open in another window while switching from the app.
  const web = await browser.newPage({ baseURL })
  web.setDefaultTimeout(10000)
  await web.goto('/')
  await web.locator('[data-card="mem"] .card-title').click()
  await web.locator('.modal').waitFor()
  const login = await browser.newPage({ baseURL })
  await login.route('**/api/v1/auth', async route => {
    const info = await (await route.fetch()).json()
    await route.fulfill({ json: { ...info, ok: false } })
  })
  await page.locator('.settings-btn').click()
  await page.locator('[data-section="appearance"]').waitFor()
  assert.equal(await page.locator('[data-section="appearance"] select').count(), 0)
  for (const [code, settings, heading, memory, csv, signIn] of languages) {
    console.log(code)
    // The native language menu updates the config and notifies the app window.
    const saved = await page.request.post('/api/v1/config', { data: { language: code } })
    assert.equal((await saved.json()).language, code)
    await page.evaluate(() => window.dispatchEvent(new Event('vitals-config')))
    await page.locator('[data-section="mac"]').getByText(heading, { exact: true }).waitFor()
    const button = page.locator('.settings-btn')
    assert.equal(await button.getAttribute('title'), settings)
    assert.equal(await button.getAttribute('aria-label'), settings)
    await web.locator('.modal').getByRole('heading', { name: memory, exact: true }).waitFor()
    await web.locator('.modal').getByText(csv, { exact: true }).waitFor()
    assert.equal(await web.locator('html').getAttribute('lang'), code === 'zh' ? 'zh-CN' : code)
    assert.ok((await web.locator('[data-card="mem"] .card-title').textContent()).startsWith(memory))
    const gauge = page.locator('.gauge-btn')
    assert.equal(await gauge.getAttribute('title'), await gauge.getAttribute('aria-label'))
    assert.doesNotMatch(await gauge.getAttribute('title'), /[()（）]/)
    assert.doesNotMatch(await page.locator('.about-grid').textContent(), /\{\d+\}/)
    await login.goto('/')
    await login.getByRole('heading', { name: signIn, exact: true }).waitFor({ timeout: 8000 })
  }
  await page.reload()
  await page.locator('html[lang="zh-Hant"] .settings-btn[title="設定"]').waitFor()
  await login.close()
  await web.close()
})
console.log('Language menu updates and persistence passed')
