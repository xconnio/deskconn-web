<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, shallowReactive, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'

import { useAccountSession } from '@/composables/useAccountSession'
import { useMachineTabs } from '@/site/machineTabs'
import SiteBar from '@/site/SiteBar.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

import type EditorTabType from './EditorTab.vue'
import { loadTabs, saveTabs, type OpenFiles } from './savedTabs'

const EditorTab = defineAsyncComponent(() => import('./EditorTab.vue'))

const route = useRoute()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

useAccountSession(useRouter())

// Each of these is a machine's editor, one a machine, hidden while another's file shows. The bar
// has a tab for each file in them all (stripTabs).
const { tabs, activeId, openRealm, isShown, showTab, openTab, closeTab } = useMachineTabs<OpenFiles>(
  () => ({}),
  loadTabs(),
)

watch(
  [tabs, activeId],
  () => saveTabs(tabs.value, tabs.value.findIndex((t) => t.id === activeId.value)),
  { deep: true },
)

type Editor = InstanceType<typeof EditorTabType>
const editors = shallowReactive(new Map<number, Editor>())
const activeEditor = computed(() => editors.get(activeId.value ?? -1))
// Commands for editors still loading.
const waiting = new Map<number, string>()
function setEditor(id: number, instance: unknown) {
  if (!instance) {
    editors.delete(id)
    return
  }
  const editor = instance as Editor
  editors.set(id, editor)
  const command = waiting.get(id)
  waiting.delete(id)
  if (command) editor.run(command)
}

// A file's tab in the bar, by its editor's id and its own in there. NO_FILE: the tab of a machine
// with none open, only a folder, or not connected yet.
const NO_FILE = -1
const FILES_PER_EDITOR = 1_000_000
const stripId = (editorId: number, fileId: number) => editorId * FILES_PER_EDITOR + fileId + 1
function fromStripId(id: number) {
  return {
    tab: tabs.value.find((t) => t.id === Math.floor(id / FILES_PER_EDITOR))!,
    fileId: (id % FILES_PER_EDITOR) - 1,
  }
}

const stripTabs = computed(() =>
  tabs.value.flatMap((t) => {
    const machine = machinesStore.desktops.find((d) => d.realm === t.realm)?.name ?? 'Machine'
    const files = editors.get(t.id)?.files ?? []
    if (!files.length) {
      const folder = t.initialFolder?.split('/').filter(Boolean).pop()
      return [{ id: stripId(t.id, NO_FILE), label: folder ? `${folder} · ${machine}` : machine }]
    }
    return files.map((f) => ({
      ...f,
      id: stripId(t.id, f.id),
      label: tabs.value.length > 1 ? `${f.label} · ${machine}` : f.label,
    }))
  }),
)
const activeStripId = computed(() =>
  openRealm.value && activeId.value !== null
    ? stripId(activeId.value, activeEditor.value?.activeFileId ?? NO_FILE)
    : null,
)

function switchTo(id: number) {
  const { tab, fileId } = fromStripId(id)
  if (fileId !== NO_FILE) editors.get(tab.id)?.switchFile(fileId)
  showTab(tab)
}

function closeStripTab(id: number) {
  const { tab, fileId } = fromStripId(id)
  if (fileId === NO_FILE) {
    closeTab(tab.id)
    return
  }
  // Its editor asks, on show, if it has unsaved changes.
  if (editors.get(tab.id)?.files.find((f) => f.id === fileId)?.dirty) switchTo(id)
  editors.get(tab.id)?.closeFile(fileId)
}

function dragFile(id: number) {
  const { tab, fileId } = fromStripId(id)
  // Only into a pane of its own machine's editor.
  if (isShown(tab) && fileId !== NO_FILE) editors.get(tab.id)?.dragFile(fileId)
}

/** Asks for a file or folder to open on a machine, the one on show or another. */
function open(realm: string, command: 'open-file' | 'open-folder') {
  const tab = tabs.value.find((t) => t.realm === realm) ?? openTab(realm)
  showTab(tab)
  const editor = editors.get(tab.id)
  if (editor) editor.run(command)
  else waiting.set(tab.id, command)
}

const MENU_COMMANDS = ['new', 'save', 'save-as', 'download', 'close-project']
const menuCommands = computed(() => activeEditor.value?.commands.filter((c) => MENU_COMMANDS.includes(c.id)) ?? [])

/** Whether tab id's edits may go: its editor asks, on show, if any are unsaved. */
async function mayDiscard(id: number) {
  const editor = editors.get(id)
  if (!editor?.hasUnsaved) return true
  showTab(tabs.value.find((t) => t.id === id)!)
  return editor.requestClose()
}

async function beforeSignOut() {
  for (const { id } of [...tabs.value]) if (!(await mayDiscard(id))) return false
  return true
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if ([...editors.values()].some((editor) => editor.hasUnsaved)) e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onUnmounted(() => window.removeEventListener('beforeunload', onBeforeUnload))
</script>

<template>
  <div class="site-app">
    <SiteBar
      v-if="authStore.isAuthenticated"
      class="review-bar"
      name="Review"
      :tabs="stripTabs"
      :active-id="activeStripId"
      draggable-tabs
      menu-label="Files"
      :before-sign-out="beforeSignOut"
      @switch="switchTo"
      @close="closeStripTab"
      @add="activeEditor?.run('new')"
      @drag-start="dragFile"
    >
      <template #machines>
        <li v-for="m in machinesStore.desktops" :key="m.realm" class="open-on">
          <span class="open-on-name"><span aria-hidden="true">{{ m.icon }}</span> {{ m.name }}</span>
          <button class="dropdown-item" :aria-label="`Open file on ${m.name}`" @click="open(m.realm, 'open-file')">
            Open file…
          </button>
          <button class="dropdown-item" :aria-label="`Open folder on ${m.name}`" @click="open(m.realm, 'open-folder')">
            Open folder…
          </button>
        </li>
      </template>
      <template #menu>
        <li v-if="menuCommands.length"><hr class="dropdown-divider" /></li>
        <li v-for="c in menuCommands" :key="c.id">
          <button class="dropdown-item" @click="c.run()"><i class="bi" :class="c.icon"></i> {{ c.label }}</button>
        </li>
      </template>
      <template #actions><div id="editor-actions"></div></template>
    </SiteBar>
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
          @close="closeTab(tab.id)"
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

/* deskconn-desktop's terminal: the open tab is the editor's colour and runs into it, the others
   lie flat on the bar. .site-bar and .site-tabs: over SiteBar's and TabStrip's own, which are scoped. */
.review-bar.site-bar {
  padding-bottom: 0;
  border-bottom-color: #2c2c30;
  background: #141416;
}

.review-bar.site-bar .site-tabs-row {
  align-self: flex-end;
  /* Over the bar's line, which the open tab hides. */
  margin-bottom: -1px;
}

.review-bar.site-bar .site-tabs .tab-item {
  height: 36px;
  border-right: none;
  border-radius: 6px 6px 0 0;
  color: #94a3b8;
  font-size: 0.8rem;
}

.review-bar.site-bar .site-tabs .tab-item:hover {
  background: #26262a;
  color: #d4d4d4;
}

.review-bar.site-bar .site-tabs:not(.tab-bar--terminal) .tab-item.tab-active {
  background: #1e1e1e;
  color: #d4d4d4;
  box-shadow: none;
}

/* A machine in the Files menu. */
.open-on {
  display: flex;
  align-items: center;
  padding-left: 0.7rem;
  color: #21313f;
  font-size: 0.85rem;
}

.open-on-name {
  flex: 1;
  margin-right: 1.5rem;
  white-space: nowrap;
}

.open-on .dropdown-item {
  width: auto;
}
</style>
