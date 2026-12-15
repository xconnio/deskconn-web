import { createApp } from 'vue'
import { createPinia } from 'pinia'
import 'bootstrap/dist/css/bootstrap.min.css'
import 'bootstrap/dist/js/bootstrap.bundle.min.js'
import 'bootstrap-icons/font/bootstrap-icons.css'
import '@/assets/theme.css'
import { installLongPressContextMenu } from '@/utils/longPressContextMenu'

import App from './App.vue'
import router from './router'

const app = createApp(App)
app.use(createPinia())
app.use(router)

installLongPressContextMenu()

// As the web app (src/main.ts): never inside another site's frame.
if (window.top !== window.self) {
  document.body.textContent = 'Deskconn cannot be opened inside another page.'
} else {
  router.isReady().then(() => app.mount('#app'))
}
