<script setup lang="ts">
import { computed, defineAsyncComponent, provide, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'

import TabStrip from '@/components/TabStrip.vue'
import { filesOnlyKey } from '@/composables/filesOnly'
import { useAccountSession } from '@/composables/useAccountSession'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

const DesktopFilesView = defineAsyncComponent(() => import('@/views/DesktopFilesView.vue'))

const router = useRouter()
const route = useRoute()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

useAccountSession(router)
// This site's key may only work with files (user:files): no sharing, no account settings.
provide(filesOnlyKey, true)

const signingOut = ref(false)
async function signOut() {
  signingOut.value = true
  try {
    await authStore.logout()
  } finally {
    signingOut.value = false
    router.push('/login')
  }
}

// Each tab is one machine's files, as in deskconn-terminal, and keeps its place while another
// shows. The URL names the machine of the tab on show.
interface Tab {
  id: number
  realm: string
  initialPath?: string
  // The folder it's in.
  path: string
}
const tabs = ref<Tab[]>([])
// The tab on show, or last on show while the machine list is.
const activeId = ref<number | null>(null)
let nextId = 0

const openRealm = computed(() => (route.name === 'desktop-launcher' ? String(route.params.realm) : null))
const activeTab = computed(() => tabs.value.find((t) => t.id === activeId.value))
const stripTabs = computed(() =>
  tabs.value.map((t) => {
    const name = machinesStore.desktops.find((d) => d.realm === t.realm)?.name ?? 'Machine'
    const folder = t.path.split('/').filter(Boolean).pop()
    return { id: t.id, label: folder ? `${name} · ${folder}` : name }
  }),
)

function showTab(tab: Tab) {
  activeId.value = tab.id
  router.push({ name: 'desktop-launcher', params: { realm: tab.realm } })
}

function openTab(realm: string, initialPath?: string) {
  const tab = { id: nextId++, realm, initialPath, path: '' }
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
    const path = route.query.path
    const tab =
      tabs.value.find((t) => t.realm === realm) ?? openTab(realm, typeof path === 'string' ? path : undefined)
    activeId.value = tab.id
  },
  { immediate: true },
)
</script>

<template>
  <div class="files-app">
    <header v-if="authStore.isAuthenticated" class="files-bar" :class="{ 'files-bar--light': openRealm }">
      <RouterLink to="/" class="files-brand">Deskconn <span>Files</span></RouterLink>
      <div v-if="tabs.length" class="files-tabs-row">
        <TabStrip
          class="files-tabs"
          :tabs="stripTabs"
          :active-id="openRealm ? activeId : null"
          new-tab-title="New tab on this machine"
          @switch="(id) => showTab(tabs.find((t) => t.id === id)!)"
          @close="closeTab"
          @add="activeTab && showTab(openTab(activeTab.realm))"
        />
        <div class="dropdown">
          <button
            class="files-menu-btn"
            title="New tab on…"
            aria-label="New tab on another machine"
            data-bs-toggle="dropdown"
            data-bs-popper-config='{"strategy":"fixed"}'
            aria-expanded="false"
          >
            <i class="bi bi-chevron-down"></i>
          </button>
          <ul class="dropdown-menu">
            <li v-for="m in machinesStore.desktops" :key="m.realm">
              <button class="dropdown-item" @click="showTab(openTab(m.realm))">
                <span aria-hidden="true">{{ m.icon }}</span> {{ m.name }}
              </button>
            </li>
          </ul>
        </div>
      </div>
      <span class="files-user" :title="authStore.user?.email">{{ authStore.user?.email }}</span>
      <button class="files-signout" :disabled="signingOut" @click="signOut">Sign out</button>
    </header>
    <main class="files-main">
      <RouterView :key="route.path" />
      <div v-for="tab in tabs" v-show="openRealm && tab.id === activeId" :key="tab.id" class="files-tab">
        <DesktopFilesView
          :realm="tab.realm"
          :initial-path="tab.initialPath"
          :focused="!!openRealm && tab.id === activeId"
          @path="tab.path = $event"
        />
      </div>
    </main>
  </div>
</template>

<style>
body {
  background: #ffffff;
}

.files-app {
  display: flex;
  flex-direction: column;
  /* Not min-height: the lists scroll inside, so the bar and its tabs stay put. */
  height: 100dvh;
}

.files-main,
.files-tab {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* The file page and its preview fill what's under the bar, not the whole window, so the tabs
   stay in reach. Isolated, to keep the preview below the bar's menu. */
.files-main {
  position: relative;
  isolation: isolate;
  /* The view slides up as it shows, which would flash a scrollbar. */
  overflow: hidden;
}

/* .files-app too: the view's own scoped styles load later, and win a tie. */
.files-app .files-main .file-explorer-page {
  min-height: 0;
  flex: 1;
}

.files-app .files-main .file-preview-overlay {
  position: absolute;
}
</style>

<style scoped>
.files-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  /* Same navy as OverviewGrid, so the bar and the Machines page read as one. */
  background: #0f172a;
}

.files-brand {
  flex-shrink: 0;
  font-weight: 700;
  color: #fff;
  text-decoration: none;
}

.files-brand:hover {
  color: #fff;
}

.files-brand span {
  color: var(--theme-accent-light);
}

.files-tabs-row {
  display: flex;
  align-items: center;
  min-width: 0;
}

.files-tabs {
  flex: 0 1 auto;
}

.files-tabs :deep(.tabs-list) {
  flex: 0 1 auto;
}

.files-tabs :deep(.tab-item.tab-active) {
  background: rgba(255, 255, 255, 0.12);
}

.files-menu-btn {
  border: none;
  border-radius: 4px;
  background: none;
  color: #a9a9a9;
  font-size: 0.7rem;
  padding: 0.35rem 0.45rem;
  cursor: pointer;
}

.files-menu-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #e2e8f0;
}

.files-user {
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #94a3b8;
  font-size: 0.875rem;
}

.files-signout {
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 6px;
  background: transparent;
  color: #e2e8f0;
  font-size: 0.875rem;
  padding: 0.2rem 0.65rem;
  cursor: pointer;
}

.files-signout:hover {
  background: rgba(255, 255, 255, 0.1);
}

/* Over an open machine's files, which are white. TabStrip is drawn for a dark bar. */
.files-bar--light {
  border-bottom-color: #e5e7eb;
  background: #fff;
}

.files-bar--light .files-brand {
  color: #0f172a;
}

.files-bar--light .files-brand span {
  color: var(--theme-accent);
}

.files-bar--light .files-tabs :deep(.tab-item),
.files-bar--light .files-tabs :deep(.tab-scroll-btn),
.files-bar--light .files-tabs :deep(.tab-add) {
  color: #475569;
  border-color: #e5e7eb;
}

.files-bar--light .files-tabs :deep(.tab-item:hover),
.files-bar--light .files-tabs :deep(.tab-scroll-btn:hover:not(:disabled)),
.files-bar--light .files-tabs :deep(.tab-add:hover) {
  background: #f1f5f9;
  color: #0f172a;
}

.files-bar--light .files-tabs :deep(.tab-item.tab-active) {
  background: #e2e8f0;
  color: #0f172a;
  box-shadow: inset 0 -2px 0 var(--theme-accent);
}

.files-bar--light .files-menu-btn {
  color: #475569;
}

.files-bar--light .files-user {
  color: #64748b;
}

.files-bar--light .files-signout {
  border-color: #cbd5e1;
  color: #334155;
}

.files-bar--light .files-menu-btn:hover,
.files-bar--light .files-signout:hover {
  background: #f1f5f9;
}

/* Phones: the tabs get a row of their own. */
@media (max-width: 767px) {
  .files-bar {
    flex-wrap: wrap;
  }

  .files-tabs-row {
    order: 1;
    width: 100%;
  }

  .files-tabs,
  .files-tabs :deep(.tabs-list) {
    flex-grow: 1;
  }

  .files-user {
    display: none;
  }

  .files-signout {
    margin-left: auto;
  }
}
</style>
