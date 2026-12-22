<script setup lang="ts">
import { computed, nextTick, onUnmounted, provide, ref, shallowRef, watch } from 'vue'

import GitFolderPicker from '@/components/GitFolderPicker.vue'
import TextEditor from '@/components/TextEditor.vue'
import { floatingWindowActionsKey } from '@/composables/floatingWindowToolbar'
import type { Session } from '@/services/xconn'
import { useSessionCacheStore } from '@/stores/sessionCache'
import { useSessionEncryptionStore } from '@/stores/sessionEncryption'
import {
  BACKEND_UPDATE_MESSAGE,
  DESKTOP_OFFLINE_MESSAGE,
  formatDesktopError,
  isNoSuchProcedureException,
} from '@/utils/desktopError'

import type { OpenFiles } from './savedTabs'

// The web app's Text Editor on one machine. Its tabs are in the site's bar with the other machines'
// (App.vue), and so are its Save and Download buttons. picker: a file or folder to pick on this
// machine, its tab in the bar on show, in place of the editor.
export type Picker = { id: number; mode: 'open-file' | 'open-folder' }
const props = defineProps<{ realm: string; focused: boolean; picker?: Picker } & OpenFiles>()
const emit = defineEmits<{ close: []; 'update-props': [props: OpenFiles]; 'picker-done': [] }>()

const sessionCacheStore = useSessionCacheStore()
const sessionEncryptionStore = useSessionEncryptionStore()

const actions = ref<HTMLElement | null>(null)
provide(floatingWindowActionsKey, actions)

// The machine's session, replaced once lost (the machine slept, the network changed), so what's open
// can still be saved.
const RETRY_DELAY_MS = 2000
const session = shallowRef<Session>()
const error = ref('')
let unmounted = false
async function connect() {
  while (!unmounted) {
    try {
      const acquired = await sessionCacheStore.acquire(props.realm)
      if (!acquired) throw new Error('Connection failed.')
      if (await acquired.refusesKey()) {
        error.value = BACKEND_UPDATE_MESSAGE
        return
      }
      // A sleeping machine's realm can be joined all the same: only its answer tells it's there.
      await sessionEncryptionStore.secure(acquired)
      if (!acquired.isConnected()) throw new Error('Connection failed.')
      acquired.onDisconnect(() => void connect())
      session.value = acquired
      return
    } catch (err) {
      // Every deskconnd exchanges keys: with no such procedure, there's none running.
      error.value = isNoSuchProcedureException(err) ? DESKTOP_OFFLINE_MESSAGE : formatDesktopError(err)
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
  }
}
void connect()
onUnmounted(() => (unmounted = true))

const editor = ref<InstanceType<typeof TextEditor> | null>(null)
const files = computed(() => editor.value?.paneStrips.flat() ?? [])

// Nothing open any more: neither a file nor a folder.
watch([() => files.value.length, () => props.initialFolder], ([count, folder], [hadCount, hadFolder]) => {
  if (!count && !folder && (hadCount || hadFolder)) emit('close')
})

// Hidden, the editor can't take the keys, and forgets where it was scrolled to.
watch(
  () => props.focused,
  (focused) => {
    const id = editor.value?.activeTabId
    if (focused && id != null) editor.value!.switchTab(id)
  },
  { flush: 'post' },
)

// One of the editor's commands, once there's an editor: not while the machine is offline.
let waiting = ''
function run(command: string) {
  if (editor.value) editor.value.commands.find((c) => c.id === command)?.run()
  else waiting = command
}
watch(editor, () => {
  if (waiting && editor.value) run(waiting)
  waiting = ''
})

// Its tab goes first: the editor, on show again, then gives the file the keys.
async function picked(path: string) {
  const mode = props.picker!.mode
  emit('picker-done')
  await nextTick()
  editor.value?.openPicked(mode, path)
}

defineExpose({
  files,
  activeFileId: computed(() => editor.value?.activeTabId ?? null),
  commands: computed(() => editor.value?.commands ?? []),
  hasUnsaved: computed(() => editor.value?.anyDirty ?? false),
  run,
  switchFile: (id: number) => editor.value?.switchTab(id),
  closeFile: (id: number) => editor.value?.requestCloseTab(id),
  dragFile: (id: number) => editor.value?.startTabDrag(id),
  /** Asks first if there are unsaved changes: whether to go on. */
  requestClose: async () => (await editor.value?.requestClose()) ?? true,
})
</script>

<template>
  <Teleport defer to="#editor-actions">
    <div v-show="focused" ref="actions" class="editor-actions"></div>
  </Teleport>
  <div class="editor-main">
    <GitFolderPicker
      v-if="session && picker"
      :key="picker.id"
      :session="session"
      :mode="picker.mode"
      :initial-path="initialFolder"
      @confirm="picked"
      @cancel="emit('picker-done')"
    />
    <div v-if="session" v-show="!picker" class="editor-host">
      <TextEditor
        ref="editor"
        hide-tabs
        :session="session"
        :realm="realm"
        :focused="focused"
        :initial-folder="initialFolder"
        :open-files="openFiles"
        :active-file="activeFile"
        @update-props="emit('update-props', $event)"
      />
    </div>
    <div v-else class="editor-status" role="status">{{ error || 'Connecting…' }}</div>
  </div>
</template>

<style scoped>
.editor-actions {
  display: flex;
  align-items: center;
  gap: 0.2rem;
  flex-shrink: 0;
}

.editor-main {
  position: relative;
  flex: 1;
  min-height: 0;
}

/* In a tab of its own, nothing behind it to dim. */
.editor-main :deep(.picker-backdrop) {
  background: none;
}

.editor-host {
  height: 100%;
}

.editor-status {
  padding: 2rem;
  color: #8a8a85;
  text-align: center;
}
</style>
