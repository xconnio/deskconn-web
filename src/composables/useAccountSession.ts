import { onMounted, watch } from 'vue'
import type { Router } from 'vue-router'

import { STANDALONE_REALM } from '@/config'
import { rememberReturnPath } from '@/router/returnPath'
import { useAuthStore } from '@/stores/auth'
import { useDesktopSessionsStore } from '@/stores/desktopSessions'
import { useMachinesStore } from '@/stores/machines'

/**
 * Signs back in on load and keeps the machine list in step with who's signed in: for the web
 * app and the files and terminal sites (files/, terminal/) alike, from their App.vue.
 */
export function useAccountSession(router: Router) {
  const authStore = useAuthStore()
  const machinesStore = useMachinesStore()
  const desktopSessionsStore = useDesktopSessionsStore()

  watch(
    () => [authStore.session, authStore.standalone] as const,
    ([session, standalone]) => {
      if (standalone) {
        machinesStore.setStandaloneMachine(new URL(standalone.url).host, STANDALONE_REALM)
        return
      }
      if (session) {
        machinesStore.fetchMachines(session)
        return
      }

      machinesStore.clearMachines()
      desktopSessionsStore.reset()
    },
    { immediate: true },
  )

  onMounted(async () => {
    try {
      const success = await authStore.autoLogin()
      if (success) {
        if (
          router.currentRoute.value.path === '/login' ||
          router.currentRoute.value.path === '/register'
        ) {
          router.push('/')
        }
      } else if (router.currentRoute.value.meta.requiresAuth) {
        // No stored principal, or it was expired/deleted (autoLogin already
        // cleared it) — a route that requires auth was only reachable because
        // `user` was optimistically loaded from stale localStorage at store
        // creation, before this real check ran.
        rememberReturnPath(router.currentRoute.value.fullPath)
        router.push('/login')
      }
    } catch (err) {
      console.error('Auto-login failed', err)
      authStore.logout()
      if (router.currentRoute.value.path !== '/login') {
        router.push('/login')
      }
    }
  })
}
