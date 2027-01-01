// Two compact surfaces of the same page: the menu bar panel (?panel=1) and the
// always-on-top floating window (?gauge=1). Both show the cards in one column, read-only.
import { SURFACE } from './cards'
import { CAN_EDIT } from './appKey'

export const IS_PANEL = SURFACE === 'panel'
export const IS_GAUGE = SURFACE === 'gauge'
export const IS_COMPACT = IS_PANEL || IS_GAUGE
/** True inside a Vitals app window: the app adds app=1 and its key to its own windows. */
export const IN_APP = CAN_EDIT && new URLSearchParams(window.location.search).has('app')

/** Asks the native side to act: the app intercepts the /__panel/<action> navigation, so the page stays where it is. */
export function panelAction(action: 'open' | 'quit' | 'gauge' | 'full' | 'github' | `size/${number}`) {
  window.location.href = `/__panel/${action}`
}
