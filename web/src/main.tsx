import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
// Font of the pink theme (Fredoka, OFL, bundled). The font file is fetched only when a theme uses it.
import '@fontsource-variable/fredoka/wght.css'
import './themes/classic.css'
import './themes/metal.css'
import './themes/frosted.css'
import './themes/glass.css'
import './themes/skeuo.css'
import './themes/pink.css'
import { installSpotlight } from './spotlight'

installSpotlight()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)