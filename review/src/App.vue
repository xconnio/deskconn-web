<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'

import { useAccountSession } from '@/composables/useAccountSession'
import { useMachineTabs } from '@/site/machineTabs'
import SiteBar from '@/site/SiteBar.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

import { loadTabs, saveTabs, type OpenFiles } from './savedTabs'

const EditorTab = defineAsyncComponent(() => import('./EditorTab.vue'))

const route = useRoute()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

useAccountSession(useRouter())

// Each tab is one editor, on a folder or some files of one machine.
const { tabs, activeId, openRealm, activeTab, isShown, showTab, openTab, closeTab } = useMachineTabs<OpenFiles>(
  () => ({}),
  loadTabs(),
)

watch(
  [tabs, activeId],
  () => saveTabs(tabs.value, tabs.value.findIndex((t) => t.id === activeId.value)),
  { deep: true },
)

const stripTabs = computed(() =>
  tabs.value.map((t) => {
    const name = machinesStore.desktops.find((d) => d.realm === t.realm)?.name ?? 'Machine'
    const open = (t.initialFolder ?? t.activeFile)?.split('/').filter(Boolean).pop()
    return { id: t.id, label: open ? `${name} · ${open}` : name }
  }),
)

function addTab(realm = activeTab.value?.realm) {
  if (realm) showTab(openTab(realm))
}

type Editor = { hasUnsaved(): boolean; requestClose(): Promise<boolean> }
const editors = new Map<number, Editor>()
function setEditor(id: number, editor: unknown) {
  if (editor) editors.set(id, editor as Editor)
  else editors.delete(id)
}

/** Whether tab id's edits may go: its editor asks, on show, if any are unsaved. */
async function mayDiscard(id: number) {
  const editor = editors.get(id)
  if (!editor?.hasUnsaved()) return true
  showTab(tabs.value.find((t) => t.id === id)!)
  return editor.requestClose()
}

async function requestClose(id: number) {
  if (await mayDiscard(id)) closeTab(id)
}

async function beforeSignOut() {
  for (const { id } of [...tabs.value]) if (!(await mayDiscard(id))) return false
  return true
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if ([...editors.values()].some((editor) => editor.hasUnsaved())) e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onUnmounted(() => window.removeEventListener('beforeunload', onBeforeUnload))
</script>

<template>
  <div class="site-app">
    <SiteBar
      v-if="authStore.isAuthenticated"
      name="Review"
      :tabs="stripTabs"
      :active-id="openRealm ? activeId : null"
      :before-sign-out="beforeSignOut"
      @switch="(id) => showTab(tabs.find((t) => t.id === id)!)"
      @close="requestClose"
      @add="addTab"
    />
    <main class="site-main">
      <RouterView :key="route.path" />
      <div v-for="tab in tabs" v-show="isShown(tab)" :key="tab.id" class="editor-tab">
        <EditorTab
          :ref="(editor) => setEditor(tab.id, editor)"
          :realm="tab.realm"
          :focused="isShown(tab)"
          :initial-folder="tab.initialFolder"
          :open-files="tab.openFiles"
          :active-file="tab.activeFile"
          @update-props="Object.assign(tab, $event)"
          @close="requestClose(tab.id)"
        />
      </div>
    </main>
  </div>
</template>

<style>
@import '@/site/site.css';

/* The sign-in page's, as the files site's. */
body {
  background: #ffffff;
}

.editor-tab {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* The editor's, while it loads. */
  background: #1e1e1e;
}
</style>
