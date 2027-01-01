import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { IN_APP } from './panel'
import { installSpotlight } from './spotlight'

document.documentElement.classList.toggle('native', IN_APP)
installSpotlight()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)