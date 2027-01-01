// Which cards each surface shows, and in what order.
//
// Three surfaces, three independent lists: the main dashboard (`card_order` / `hidden_cards`),
// the menu bar panel (`panel_order` / `panel_hidden`) and the floating window (`gauge_order` /
// `gauge_hidden`). The dashboard and the settings page both go through here, so the list in
// settings and the cards on the dashboard are the same order read two ways.
import { tr } from './i18n'
import { seriesAvailable, seriesInfo, seriesLabel } from './series'
import type { ConfigResponse, Snapshot } from './types'

export type Surface = 'main' | 'panel' | 'gauge'

const query = new URLSearchParams(window.location.search)
/** The surface this page is: `?panel=1` is the menu bar panel, `?gauge=1` the floating window */
// A browser opens the floating window by window name, so its address carries no parameter.
export const GAUGE_WINDOW = 'vitals-gauge'
export const SURFACE: Surface = query.has('panel') ? 'panel' : query.has('gauge') || window.name === GAUGE_WINDOW ? 'gauge' : 'main'

// Built-in order. `disk` stands for the disks: one card per disk on the dashboard, one merged
// card (`disks`) on the two narrow surfaces.
const BUILT_IN = ['cpu', 'mem', 'gpu', 'power', 'temp', 'fan', 'disk', 'net', 'battery', 'proc', 'freq']
// The floating window starts as the four charts a power gadget shows; everything else is off there
const GAUGE_DEFAULT = ['power', 'freq', 'temp', 'cpu']

const NAMES: Record<string, [string, string]> = {
  cpu: ['CPU', 'CPU'], mem: ['Memory', '内存'], gpu: ['GPU', 'GPU'], power: ['Power', '功耗'],
  temp: ['Temperature', '温度'], fan: ['Fans', '风扇'], disks: ['Disks', '硬盘'], net: ['Network', '网络'],
  battery: ['Battery', '电池'], proc: ['Processes', '进程'], freq: ['CPU frequency', 'CPU 频率'],
}

const isDisk = (id: string) => id.startsWith('disk-')

export type CardEntry = { id: string; label: string }

/** Every card this Mac can show on a surface, in the surface's built-in order */
export function availableCards(surface: Surface, snapshot: Snapshot | null | undefined, config: ConfigResponse | null | undefined): CardEntry[] {
  const disks = snapshot?.disk.devices ?? []
  const fixed = BUILT_IN.flatMap((id): CardEntry[] => {
    if (id === 'disk') {
      if (surface === 'main') return disks.map((d) => ({ id: `disk-${d.name}`, label: d.display_name || d.name }))
      return disks.length ? [{ id: 'disks', label: tr(...NAMES.disks) }] : []
    }
    // Hardware this Mac does not have gets no card: no fans, no battery, no frequency reading
    if (snapshot && id === 'fan' && snapshot.fans.length === 0) return []
    if (snapshot && id === 'battery' && snapshot.battery == null) return []
    if (snapshot && id === 'freq' && snapshot.cpu.freq_p_mhz == null) return []
    return [{ id, label: tr(...NAMES[id]) }]
  })
  const extra = (config?.custom_series ?? []).flatMap((name): CardEntry[] => {
    const info = seriesInfo(name)
    if (!info || !seriesAvailable(name, snapshot)) return []
    return [{ id: `custom-${name}`, label: seriesLabel(info, snapshot?.device) }]
  })
  const all = [...fixed, ...extra]
  if (surface !== 'gauge') return all
  return [...GAUGE_DEFAULT.flatMap((id) => all.filter((c) => c.id === id)), ...all.filter((c) => !GAUGE_DEFAULT.includes(c.id))]
}

function saved(surface: Surface, config: ConfigResponse | null | undefined): { order: string[]; hidden: string[] } {
  if (surface === 'panel') return { order: config?.panel_order ?? [], hidden: config?.panel_hidden ?? [] }
  if (surface === 'gauge') return { order: config?.gauge_order ?? [], hidden: config?.gauge_hidden ?? [] }
  return { order: config?.card_order ?? [], hidden: config?.hidden_cards ?? [] }
}

/** A card that is in neither saved list is new to the surface: is it on? */
const onByDefault = (surface: Surface, id: string) => (surface === 'gauge' ? GAUGE_DEFAULT.includes(id) : id !== 'freq')

/**
 * The surface's cards in order. `all` is every available card (hidden ones keep their place, so
 * the settings list can show and move them); `shown` is the ones actually on the surface.
 */
export function arrange(surface: Surface, config: ConfigResponse | null | undefined, available: string[]): { all: string[]; shown: string[] } {
  const { order, hidden } = saved(surface, config)
  // Old configs name the disks with one `disk` token
  const legacyDisks = surface === 'main' && order.includes('disk')
  const listed = [...new Set(order.flatMap((id) => (id === 'disk' && surface === 'main' ? available.filter(isDisk) : [id])))]
  const all = listed.filter((id) => available.includes(id))
  for (const id of available) {
    if (all.includes(id)) continue
    // A disk plugged in after the order was saved goes next to the other disks, not to the end
    const lastDisk = isDisk(id) ? all.map(isDisk).lastIndexOf(true) : -1
    if (lastDisk >= 0) all.splice(lastDisk + 1, 0, id)
    else all.push(id)
  }
  const off = new Set(hidden)
  const shown = all.filter((id) => {
    if (off.has(id) || (isDisk(id) && off.has('disk'))) return false
    return order.includes(id) || (legacyDisks && isDisk(id)) || onByDefault(surface, id)
  })
  return { all, shown }
}

/**
 * The config patch that saves a surface's list. Both lists are written every time: a card that is
 * off is named in the hidden list, so "in neither list" keeps meaning "new here".
 */
export function listPatch(surface: Surface, config: ConfigResponse | null | undefined, all: string[], shown: string[]): Record<string, string[]> {
  const on = new Set(shown)
  // Cards that are not here right now (an unplugged disk) keep their hidden mark
  const away = saved(surface, config).hidden.filter((id) => id !== 'disk' && !all.includes(id))
  const hidden = [...all.filter((id) => !on.has(id)), ...away]
  if (surface === 'panel') return { panel_order: all, panel_hidden: hidden }
  if (surface === 'gauge') return { gauge_order: all, gauge_hidden: hidden }
  return { card_order: all, hidden_cards: hidden }
}

/** The shown cards were reordered (dragged on the dashboard): the full list with the hidden ones left where they are */
export function withShownOrder(all: string[], shown: string[], next: string[]): string[] {
  const on = new Set(shown)
  const queue = next.filter((id) => on.has(id))
  let i = 0
  return all.map((id) => (on.has(id) ? queue[i++] ?? id : id))
}
