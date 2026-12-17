<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'

import ConfirmDialog from '@/components/ConfirmDialog.vue'
import TerminalMenu, { type TerminalMenuItem } from '@/components/TerminalMenu.vue'
import { useAccountSession } from '@/composables/useAccountSession'
import type { CloseableWindowInstance } from '@/composables/useWindowManager'
import { listTerminals } from '@/services/terminalStream'
import { useMachineTabs } from '@/site/machineTabs'
import SiteBar from '@/site/SiteBar.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'
import { useSessionCacheStore } from '@/stores/sessionCache'
import { BACKEND_UPDATE_MESSAGE, formatDesktopError } from '@/utils/desktopError'
import { groupedByRealm, KEY_LABELS, moved, tabAction, type TerminalAction } from '@/utils/terminalKeys'
import { terminalCssVars } from '@/utils/terminalSettings'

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

// After the active tab; on realm, or its machine. In the active tab's directory, if on its machine.
function addTab(realm = activeTab.value?.realm, from = activeTab.value) {
  if (!realm) return
  const prevSession = (from?.realm === realm && from.session) || undefined
  const tab = openTab(realm, { prevSession })
  if (from) tabs.value = moved(tabs.value, tabs.value.length - 1, tabs.value.indexOf(from) + 1) ?? tabs.value
  showTab(tab)
}

function moveTab(from: number, to: number) {
  const next = moved(tabs.value, from, to)
  if (!next) return
  tabs.value = next
  switchTab(next[to]!.id)
}

function groupTabs() {
  tabs.value = groupedByRealm(tabs.value)
}

const tabMenu = ref<{ x: number; y: number; id: number } | null>(null)
const tabMenuItems = computed<TerminalMenuItem[]>(() => {
  const tab = tabs.value.find((t) => t.id === tabMenu.value?.id)
  return [
    { label: 'New Tab Here', run: () => addTab(tab?.realm, tab) },
    { label: 'Group Tabs by Machine', keys: KEY_LABELS.group, run: groupTabs },
    { label: 'Close Tab', run: () => void requestClose(tab!.id) },
  ]
})

type Panel = CloseableWindowInstance & { runAction(action: TerminalAction): void; focus(): void }
const panels = new Map<number, Panel>()
function setPanel(id: number, panel: unknown) {
  if (panel) panels.set(id, panel as Panel)
  else panels.delete(id)
}

// Clicking a tab takes the keys from its terminal, even when it's the one on show.
function switchTab(id: number) {
  const tab = tabs.value.find((t) => t.id === id)
  if (!tab) return
  showTab(tab)
  void nextTick(() => panels.get(id)?.focus())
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

function onKeydown(e: KeyboardEvent) {
  const action = openRealm.value ? tabAction(e) : null
  if (!action) return
  if (typeof action === 'object' && 'show' in action) {
    const tab = tabs.value[action.show]
    if (!tab) return
    showTab(tab)
  } else {
    // Elsewhere than in a terminal, as in Find, these keys select words.
    if (!(e.target as Element).closest?.('.xterm')) return
    const from = tabs.value.findIndex((t) => t.id === activeId.value)
    if (action === 'group') groupTabs()
    else moveTab(from, from + action.move)
  }
  e.preventDefault()
  e.stopPropagation()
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
      :style="openRealm ? terminalCssVars : undefined"
      terminal
      :tabs="stripTabs"
      :active-id="openRealm ? activeId : null"
      @switch="switchTab"
      @close="requestClose"
      @add="addTab"
      @move="moveTab"
      @tab-menu="(id, e) => (tabMenu = { id, x: e.clientX, y: e.clientY })"
    >
      <template #menu>
        <li><hr class="dropdown-divider" /></li>
        <li><button class="dropdown-item" @click="reopenDetached">Reopen detached shells</button></li>
        <li><button class="dropdown-item" @click="panels.get(activeId!)?.runAction('settings')">Settings…</button></li>
      </template>
    </SiteBar>
    <TerminalMenu v-if="tabMenu" :x="tabMenu.x" :y="tabMenu.y" :items="tabMenuItems" @close="tabMenu = null" />
    <main class="site-main">
      <RouterView :key="route.path" />
      <!-- Hidden, not left out of the layout: a shell out of sight keeps its size. -->
      <div v-for="tab in tabs" :key="tab.id" class="shell-tab" :class="{ 'shell-tab--hidden': !isShown(tab) }" :style="terminalCssVars">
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

/* Over a shell, slim and on the terminal's own background, with nothing between the two; the
   machine list's navy otherwise. .site-app outranks the bar's own. */
.site-app .site-bar--shell {
  gap: 0.75rem;
  min-height: 36px;
  padding: 4px 10px;
  border-bottom: none;
  background: var(--term-bg);
  font-size: 13px;
}

.site-app .site-bar--shell .site-brand {
  font-weight: 600;
}

.site-app .site-bar--shell .site-user,
.site-app .site-bar--shell .site-signout,
.site-app .site-bar--shell .site-menu-btn {
  color: var(--term-muted);
  font-size: 12.5px;
}

.site-app .site-bar--shell .site-signout {
  border-color: transparent;
}

.site-app .site-bar--shell :is(.site-signout, .site-menu-btn):hover {
  background: var(--term-hover);
  color: var(--term-fg);
}

.site-app .site-bar--shell .site-tabs-row .dropdown-menu {
  padding: 4px;
  border-color: var(--term-border);
  border-radius: 8px;
  background: var(--term-popup);
}

.site-app .site-bar--shell .site-tabs-row .dropdown-menu .dropdown-item {
  padding: 6px 12px;
  border-radius: 6px;
  color: var(--term-fg);
  font-size: 14px;
  font-weight: 400;
}

.site-app .site-bar--shell .site-tabs-row .dropdown-menu .dropdown-item:is(:hover, :focus, :active) {
  background: var(--term-hover);
  color: var(--term-fg);
}

.site-app .site-bar--shell .site-tabs-row .dropdown-menu .dropdown-divider {
  border-color: var(--term-border);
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
  background: var(--term-bg);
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
