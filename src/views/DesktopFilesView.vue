<script setup lang="ts">
import { markRaw, provide, ref, shallowRef } from 'vue'

import EmbeddedDesktopFiles from '@/components/EmbeddedDesktopFiles.vue'
import FilePreviewModal from '@/components/FilePreviewModal.vue'
import DownloadToast from '@/components/DownloadToast.vue'
import { floatingWindowActionsKey } from '@/composables/floatingWindowToolbar'
import type { Session } from '@/services/xconn'
import { downloadFile, type DownloadProgressState } from '@/utils/fileDownload'
import { getFilePreviewType } from '@/utils/fileTypes'

// The Files app on a page of its own: the web app's /machine/:realm/files, and each
// of files.deskconn.com's tabs (files/). The desktop shows the same EmbeddedDesktopFiles in a window.

type PreviewEntry = { path: string; name: string; size: number }

const props = defineProps<{
  realm: string
  initialPath?: string
  /** Takes the keyboard shortcuts: off for a tab that isn't showing. */
  focused?: boolean
}>()

const emit = defineEmits<{ path: [path: string] }>()

// With no windows here, a preview opens over the page (in files/, over its tab), as a download does what can't be previewed.
const preview = shallowRef<{ session: Session; entry: PreviewEntry; entries: PreviewEntry[] } | null>(null)
const previewTitle = ref('')
// Where the preview puts its Edit and Download buttons, as in a window's titlebar.
const previewActions = ref<HTMLElement | null>(null)
provide(floatingWindowActionsKey, previewActions)
const downloadProgress = ref<DownloadProgressState | null>(null)

function onPreviewFile(session: Session, entry: PreviewEntry, entries: PreviewEntry[]) {
  if (getFilePreviewType(entry.name) === 'none') {
    downloadFile(session, props.realm, entry, downloadProgress)
    return
  }
  previewTitle.value = entry.name
  preview.value = { session: markRaw(session), entry, entries }
}
</script>

<template>
  <div class="file-explorer-page fade-in-up">
    <EmbeddedDesktopFiles
      :realm="realm"
      :initial-path="initialPath"
      :focused="focused"
      @update-props="emit('path', $event.initialPath)"
      @preview-file="onPreviewFile"
    />
  </div>

  <div v-if="preview" class="file-preview-overlay" role="dialog" :aria-label="previewTitle">
    <div class="file-preview-bar">
      <span class="file-preview-title">{{ previewTitle }}</span>
      <div ref="previewActions" class="file-preview-actions"></div>
      <button class="file-preview-close" title="Close" aria-label="Close" @click="preview = null">
        <i class="bi bi-x-lg"></i>
      </button>
    </div>
    <FilePreviewModal
      :key="preview.entry.path"
      :session="preview.session"
      :realm="realm"
      :entry="preview.entry"
      :entries="preview.entries"
      :focused="focused"
      @update-title="previewTitle = $event"
    />
  </div>

  <DownloadToast v-if="downloadProgress" :progress="downloadProgress" />
</template>

<style scoped>
.file-explorer-page {
  padding: 0 1rem 1.5rem;
}

@media (min-width: 768px) {
  .file-explorer-page {
    padding: 0 1.75rem 1.5rem;
    min-height: 100dvh;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
  }
}

.file-preview-overlay {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  flex-direction: column;
  background: #fff;
}

.file-preview-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.5rem 0.4rem 1rem;
  border-bottom: 1px solid #e5e7eb;
}

.file-preview-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.file-preview-actions {
  display: flex;
  gap: 0.25rem;
}

/* A finger's size; the preview draws its own for a small window titlebar. */
.file-preview-close,
.file-preview-actions :deep(button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: none;
  color: #334155;
  font-size: 1.15rem;
  cursor: pointer;
}

.file-preview-close:hover,
.file-preview-actions :deep(button:hover:not(:disabled)) {
  background: #f1f5f9;
}
</style>
