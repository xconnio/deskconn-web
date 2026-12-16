import { createApp, type Component } from 'vue'
import { createPinia } from 'pinia'
import 'bootstrap/dist/css/bootstrap.min.css'
import 'bootstrap/dist/js/bootstrap.bundle.min.js'
import 'bootstrap-icons/font/bootstrap-icons.css'
import '@/assets/theme.css'
import { installLongPressContextMenu } from '@/utils/longPressContextMenu'

import { createSiteRouter } from './router'
import type { Site } from './site'

/** Starts a site (files/, terminal/) with its App.vue. */
export function mountSite(App: Component, site: Site) {
  const router = createSiteRouter(site)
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
}
