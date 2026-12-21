<script setup lang="ts">
import { onUnmounted, provide, ref, shallowRef } from 'vue'

import TextEditor from '@/components/TextEditor.vue'
import { floatingWindowActionsKey, floatingWindowToolbarKey } from '@/composables/floatingWindowToolbar'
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

// The web app's Text Editor, with a bar where its window's titlebar would be: its Files menu,
// file tabs, and Save and Download buttons go there.
const props = defineProps<{ realm: string; focused: boolean } & OpenFiles>()
const emit = defineEmits<{ close: []; 'update-props': [props: OpenFiles] }>()

const sessionCacheStore = useSessionCacheStore()
const sessionEncryptionStore = useSessionEncryptionStore()

const toolbar = ref<HTMLElement | null>(null)
const actions = ref<HTMLElement | null>(null)
provide(floatingWindowToolbarKey, toolbar)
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
defineExpose({
  hasUnsaved: () => editor.value?.anyDirty ?? false,
  /** Asks first if there are unsaved changes: whether to go on. */
  requestClose: async () => (await editor.value?.requestClose()) ?? true,
})
</script>

<template>
  <div class="editor-bar">
    <div ref="toolbar" class="editor-bar-toolbar"></div>
    <div ref="actions" class="editor-bar-actions"></div>
  </div>
  <div class="editor-main">
    <TextEditor
      v-if="session"
      ref="editor"
      :session="session"
      :realm="realm"
      :focused="focused"
      :initial-folder="initialFolder"
      :open-files="openFiles"
      :active-file="activeFile"
      @update-props="emit('update-props', $event)"
      @close="emit('close')"
    />
    <div v-else class="editor-status" role="status">{{ error || 'Connecting…' }}</div>
  </div>
</template>

<style scoped>
/* A window's dark titlebar (FloatingWindow's .fwin-titlebar--dark). */
.editor-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-shrink: 0;
  min-height: 33px;
  padding: 0.25rem 0.6rem;
  border-bottom: 1px solid #1a1a1a;
  background: linear-gradient(#3c3c3c, #333333);
  user-select: none;
}

.editor-bar-toolbar {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
}

.editor-bar-actions {
  display: flex;
  align-items: center;
  gap: 0.2rem;
  flex-shrink: 0;
}

.editor-main {
  flex: 1;
  min-height: 0;
}

.editor-status {
  padding: 2rem;
  color: #8a8a85;
  text-align: center;
}
</style>
