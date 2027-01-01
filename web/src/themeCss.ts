// One stylesheet per theme, each its own file, so that a page holds only the theme in use.
// The inline script that vite.config.ts adds to index.html links the stored theme before the first paint.
import classic from './themes/classic.css?url'
import metal from './themes/metal.css?url'
import frosted from './themes/frosted.css?url'
import glass from './themes/glass.css?url'
import skeuo from './themes/skeuo.css?url'
import pink from './themes/pink.css?url'
// Font of the pink theme (Fredoka, OFL, bundled)
import fredoka from '@fontsource-variable/fredoka/wght.css?url'

export const THEME_CSS = {
  classic: [classic],
  metal: [metal],
  frosted: [frosted],
  glass: [glass],
  skeuo: [skeuo],
  pink: [fredoka, pink],
} as const
