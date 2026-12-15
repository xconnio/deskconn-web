import { createRouter, createWebHistory } from 'vue-router'

import { rememberReturnPath } from '@/router/returnPath'
import { useAuthStore } from '@/stores/auth'
import MachinesView from './MachinesView.vue'
import SignInView from './SignInView.vue'
import { SIGN_IN_PATH } from './signIn'

// Signing in is the web app's (signIn.ts): /login only starts it, and /signin finishes it.
const router = createRouter({
  history: createWebHistory('/'),
  routes: [
    { path: '/', name: 'home', component: MachinesView, meta: { requiresAuth: true } },
    { path: '/login', name: 'login', component: SignInView, meta: { requiresGuest: true } },
    { path: SIGN_IN_PATH, name: 'signin', component: SignInView, meta: { requiresGuest: true } },
    // A machine's files: App.vue shows them, in a tab that outlives the route.
    {
      path: '/machine/:realm',
      name: 'desktop-launcher',
      component: { render: () => null },
      meta: { requiresAuth: true },
    },
  ],
})

router.beforeEach((to) => {
  const authStore = useAuthStore()
  if (to.meta.requiresAuth && !authStore.isAuthenticated) {
    rememberReturnPath(to.fullPath)
    return '/login'
  }
  if (to.meta.requiresGuest && authStore.isAuthenticated) return '/'
})

export default router
