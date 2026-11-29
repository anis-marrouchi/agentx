import './brand.css'
import DefaultTheme from 'vitepress/theme'
import ScreenshotTour from './components/ScreenshotTour.vue'
import TryShell from './components/TryShell.vue'
import TryDesktop from './components/TryDesktop.vue'
export default {
  extends: DefaultTheme,
  enhanceApp({ app }) { app.component('ScreenshotTour', ScreenshotTour); app.component('TryShell', TryShell); app.component('TryDesktop', TryDesktop) },
}
