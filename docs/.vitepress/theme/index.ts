import './brand.css'
import DefaultTheme from 'vitepress/theme'
import ScreenshotTour from './components/ScreenshotTour.vue'
import TryShell from './components/TryShell.vue'
import TryDesktop from './components/TryDesktop.vue'
import TryRecord from './components/TryRecord.vue'
import DocDemo from './components/DocDemo.vue'
export default {
  extends: DefaultTheme,
  enhanceApp({ app }) { app.component('ScreenshotTour', ScreenshotTour); app.component('TryShell', TryShell); app.component('TryDesktop', TryDesktop); app.component('TryRecord', TryRecord); app.component('DocDemo', DocDemo) },
}
