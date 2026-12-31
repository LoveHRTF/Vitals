import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
// 樱花粉风格的字体（Fredoka，OFL 许可，随包内嵌；只有用到它的风格才会去取字体文件）
import '@fontsource-variable/fredoka/wght.css'
// 默认风格在 styles.css 的基础上再加的质感和动效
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