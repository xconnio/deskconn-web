import { createApp } from 'vue'
import { createPinia } from 'pinia'
import 'bootstrap/dist/css/bootstrap.min.css'
import 'bootstrap/dist/js/bootstrap.bundle.min.js'
import 'bootstrap-icons/font/bootstrap-icons.css'
import './assets/theme.css'

import App from './App.vue'
import router from './router'
import { installLongPressContextMenu } from './utils/longPressContextMenu'

const app = createApp(App)

app.use(createPinia())
app.use(router)

installLongPressContextMenu()

// Machine wallpaper images cached by older versions; safe to drop once browsers have updated.
indexedDB.deleteDatabase('deskconn-wallpaper')

// No page may run inside another site's frame, so none can trick a click (share sign-in, CLI
// approval). GitHub Pages can't send frame-ancestors, and a <meta> one is ignored: refuse here.
if (window.top !== window.self) {
  document.body.textContent = 'Deskconn cannot be opened inside another page.'
} else {
  router.isReady().then(() => app.mount('#app'))
}
