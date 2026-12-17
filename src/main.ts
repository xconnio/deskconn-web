import { createApp, watch } from 'vue'
import { createPinia } from 'pinia'
import 'bootstrap/dist/css/bootstrap.min.css'
import 'bootstrap/dist/js/bootstrap.bundle.min.js'
import 'bootstrap-icons/font/bootstrap-icons.css'
import './assets/theme.css'

import App from './App.vue'
import router from './router'
import { useAuthStore } from './stores/auth'
import { installLongPressContextMenu } from './utils/longPressContextMenu'

const app = createApp(App)

app.use(createPinia())
app.use(router)

// Lets deskconn.com, which can't read this site's storage, label its button "Open Deskconn"
// rather than "Log in". Browsers ignore it on hosts outside deskconn.com.
const auth = useAuthStore()
watch(
  () => auth.isAuthenticated,
  (signedIn) => {
    document.cookie = `deskconn_signed_in=1; Domain=deskconn.com; Path=/; Max-Age=${signedIn ? 31536000 : 0}; Secure; SameSite=Lax`
  },
  { immediate: true },
)

installLongPressContextMenu()

// Machine wallpaper images cached by older versions; safe to drop once browsers have updated.
indexedDB.deleteDatabase('deskconn-wallpaper')

// No page may run inside another site's frame, so none can trick a click (share sign-in, CLI
// approval). Hosts send frame-ancestors (vercel.json, nginx.conf); a <meta> one is ignored, so
// refuse here too, for hosts that send no headers.
if (window.top !== window.self) {
  document.body.textContent = 'Deskconn cannot be opened inside another page.'
} else {
  router.isReady().then(() => app.mount('#app'))
}
