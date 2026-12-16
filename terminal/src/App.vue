<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'

import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { useAccountSession } from '@/composables/useAccountSession'
import type { CloseableWindowInstance } from '@/composables/useWindowManager'
import { listTerminals } from '@/services/terminalStream'
import { useMachineTabs } from '@/site/machineTabs'
import SiteBar from '@/site/SiteBar.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'
import { useSessionCacheStore } from '@/stores/sessionCache'
import { BACKEND_UPDATE_MESSAGE, formatDesktopError } from '@/utils/desktopError'

import { loadTabs, saveTabs } from './savedTabs'

const TerminalPanel = defineAsyncComponent(() => import('@/components/TerminalPanel.vue'))

const route = useRoute()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()
const sessionCacheStore = useSessionCacheStore()

useAccountSession(useRouter())

// Each tab is one shell. session: the machine's persistent one it's attached to, which a refresh
// attaches to again (see TerminalPanel).
const { tabs, activeId, openRealm, activeTab, isShown, showTab, openTab, closeTab } = useMachineTabs<{
  session: string
  title: string
  prevSession?: string
}>(() => ({ session: '', title: '' }), loadTabs())

watch(
  [tabs, activeId],
  () => saveTabs(tabs.value, tabs.value.findIndex((t) => t.id === activeId.value)),
  { deep: true },
)

const machineName = (realm: string) => machinesStore.desktops.find((d) => d.realm === realm)?.name ?? 'Machine'
const stripTabs = computed(() =>
  tabs.value.map((t) => {
    const name = machineName(t.realm)
    return { id: t.id, label: t.title ? `${name} · ${t.title}` : name }
  }),
)

// On realm; or, on the active tab's machine, in its directory.
function addTab(realm?: string) {
  const from = activeTab.value
  if (realm) showTab(openTab(realm))
  else if (from) showTab(openTab(from.realm, { prevSession: from.session || undefined }))
}

const panels = new Map<number, CloseableWindowInstance>()
function setPanel(id: number, panel: unknown) {
  if (panel) panels.set(id, panel as CloseableWindowInstance)
  else panels.delete(id)
}

// Closing a tab ends its shell; asks first if a command is running in it.
const asking = shallowRef<{ message: string; answer: (ok: boolean) => void } | null>(null)
function ask(_title: string, message: string) {
  asking.value?.answer(false)
  return new Promise<boolean>((resolve) => {
    asking.value = {
      message,
      answer: (ok) => {
        asking.value = null
        resolve(ok)
      },
    }
  })
}
async function requestClose(id: number) {
  if ((await panels.get(id)?.requestClose?.(ask)) === false) return
  closeTab(id)
}

// The shells left running on the active tab's machine with nothing attached, such as those of a
// closed browser tab, each in a tab.
const notice = ref('')
let noticeTimer: ReturnType<typeof setTimeout> | undefined
function say(message: string) {
  notice.value = message
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (notice.value = ''), 4000)
}
async function reopenDetached() {
  const realm = activeTab.value?.realm
  if (!realm) return
  try {
    const session = await sessionCacheStore.acquire(realm)
    if (!session) throw new Error('Connection failed.')
    if (await session.refusesKey()) return say(BACKEND_UPDATE_MESSAGE)
    const detached = (await listTerminals(session, realm)).filter(
      (s) => !s.attached && !tabs.value.some((t) => t.session === s.id),
    )
    if (!detached.length) return say(`No detached shells on ${machineName(realm)}.`)
    const opened = detached.map((s) => openTab(realm, { session: s.id }))
    showTab(opened[opened.length - 1]!)
  } catch (err) {
    say(formatDesktopError(err))
  }
}

// Alt+1 to Alt+9, as in the web app's terminal.
function onKeydown(e: KeyboardEvent) {
  if (!openRealm.value || !e.altKey || e.ctrlKey || e.metaKey || !/^[1-9]$/.test(e.key)) return
  const tab = tabs.value[Number(e.key) - 1]
  if (!tab) return
  e.preventDefault()
  e.stopPropagation()
  showTab(tab)
}
onMounted(() => window.addEventListener('keydown', onKeydown, true))
onUnmounted(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <div class="site-app">
    <SiteBar
      v-if="authStore.isAuthenticated"
      name="Terminal"
      :class="{ 'site-bar--shell': openRealm }"
      :tabs="stripTabs"
      :active-id="openRealm ? activeId : null"
      @switch="(id) => showTab(tabs.find((t) => t.id === id)!)"
      @close="requestClose"
      @add="addTab"
    >
      <template #menu>
        <li><hr class="dropdown-divider" /></li>
        <li><button class="dropdown-item" @click="reopenDetached">Reopen detached shells</button></li>
      </template>
    </SiteBar>
    <main class="site-main">
      <RouterView :key="route.path" />
      <!-- Hidden, not left out of the layout: a shell out of sight keeps its size. -->
      <div v-for="tab in tabs" :key="tab.id" class="shell-tab" :class="{ 'shell-tab--hidden': !isShown(tab) }">
        <TerminalPanel
          :ref="(panel) => setPanel(tab.id, panel)"
          single
          :realm="tab.realm"
          :desktop-name="machineName(tab.realm)"
          :focused="isShown(tab)"
          :prev-session="tab.prevSession"
          :initial-sessions="[tab.session]"
          @title="tab.title = $event"
          @update-props="tab.session = $event.initialSessions[0] ?? ''"
          @close="closeTab(tab.id)"
        />
      </div>
      <ConfirmDialog
        :open="!!asking"
        title="Close this shell?"
        :message="asking?.message ?? ''"
        confirm-label="Close"
        @confirm="asking?.answer(true)"
        @cancel="asking?.answer(false)"
      />
      <Transition name="dl-toast">
        <div v-if="notice" class="shell-notice" role="status">{{ notice }}</div>
      </Transition>
    </main>
  </div>
</template>

<style>
@import '@/site/site.css';

/* Black over a shell; the machine list's navy otherwise. .site-app outranks the bar's own. */
.site-app .site-bar--shell {
  background: #000000;
}

/* The sign-in page's, as the files site's. */
body {
  background: #ffffff;
}
</style>

<style scoped>
.shell-tab {
  position: absolute;
  inset: 0;
  /* The terminal's, while it loads. */
  background: #1e1e1e;
}

.shell-tab--hidden {
  visibility: hidden;
}

.shell-notice {
  position: absolute;
  bottom: 1.25rem;
  inset-inline: 1.25rem;
  z-index: 2001;
  /* Centred without transform, which its transition uses. */
  width: fit-content;
  margin-inline: auto;
  padding: 0.5rem 0.9rem;
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  background: #1e293b;
  color: #f1f5f9;
  font-size: 0.85rem;
}
</style>
