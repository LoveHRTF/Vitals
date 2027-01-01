// The native app puts a key in the URL of its own windows (?k=). The server opens its settings
// routes only to requests that carry it, so a page in a browser is read-only.
// sessionStorage keeps the key across a reload of the same window; ?k= leaves the URL once read.
const STORE = 'vitals.appKey'

function readKey(): string | null {
  const url = new URL(window.location.href)
  const fromUrl = url.searchParams.get('k')
  if (fromUrl) {
    try { sessionStorage.setItem(STORE, fromUrl) } catch { /* the key then lives in memory until a reload */ }
    url.searchParams.delete('k')
    try { window.history.replaceState(null, '', url.pathname + url.search + url.hash) } catch { /* ignore */ }
    return fromUrl
  }
  try { return sessionStorage.getItem(STORE) } catch { return null }
}

export const APP_KEY = readKey()
/** Settings, card layout and the card menu exist only in the app's own windows. */
export const CAN_EDIT = APP_KEY != null
