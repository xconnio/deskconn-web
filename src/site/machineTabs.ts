import { computed, ref, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { useAuthStore } from '@/stores/auth'

export interface MachineTab {
  id: number
  /** The machine it's on. */
  realm: string
}

/**
 * A site's tabs, each on one machine, as in deskconn-terminal: a tab keeps its place while another
 * shows. The URL names the machine of the tab on show.
 * saved: the tabs to start with, and the one of them on show.
 */
export function useMachineTabs<T extends object>(
  create: (realm: string) => T,
  saved: { tabs: (T & { realm: string })[]; active: number } = { tabs: [], active: -1 },
) {
  type Tab = T & MachineTab
  const route = useRoute()
  const router = useRouter()
  const authStore = useAuthStore()

  const tabs = ref(saved.tabs.map((t, id) => ({ ...t, id }))) as Ref<Tab[]>
  let nextId = tabs.value.length
  // The tab on show, or last on show while the machine list is.
  const activeId = ref<number | null>(tabs.value[saved.active]?.id ?? null)

  const openRealm = computed(() => (route.name === 'desktop-launcher' ? String(route.params.realm) : null))
  const activeTab = computed(() => tabs.value.find((t) => t.id === activeId.value))
  const isShown = (tab: MachineTab) => !!openRealm.value && tab.id === activeId.value

  function showTab(tab: MachineTab) {
    activeId.value = tab.id
    router.push({ name: 'desktop-launcher', params: { realm: tab.realm } })
  }

  /** Adds a tab, without showing it. extra: over what create made. */
  function openTab(realm: string, extra: Partial<T> = {}): Tab {
    const tab: Tab = { ...create(realm), ...extra, id: nextId++, realm }
    tabs.value.push(tab)
    return tab
  }

  function closeTab(id: number) {
    const i = tabs.value.findIndex((t) => t.id === id)
    if (i === -1) return
    tabs.value.splice(i, 1)
    if (activeId.value !== id) return
    const next = tabs.value[Math.min(i, tabs.value.length - 1)]
    activeId.value = next?.id ?? null
    if (!openRealm.value) return
    // Replaced, so Back doesn't reopen the closed tab.
    router.replace(next ? { name: 'desktop-launcher', params: { realm: next.realm } } : '/')
  }

  // The machine list, a link, and Back/Forward all arrive as a URL: show that machine's tab,
  // opening one if it has none.
  watch(
    [openRealm, () => authStore.isAuthenticated],
    ([realm, signedIn]) => {
      if (!signedIn) {
        tabs.value = []
        activeId.value = null
        return
      }
      if (!realm || activeTab.value?.realm === realm) return
      activeId.value = (tabs.value.find((t) => t.realm === realm) ?? openTab(realm)).id
    },
    { immediate: true },
  )

  return { tabs, activeId, openRealm, activeTab, isShown, showTab, openTab, closeTab }
}
