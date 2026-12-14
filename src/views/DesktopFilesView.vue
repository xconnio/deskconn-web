<script setup lang="ts">
import { computed, markRaw, ref, shallowRef } from 'vue'
import { useRoute } from 'vue-router'

import EmbeddedDesktopFiles from '@/components/EmbeddedDesktopFiles.vue'
import FilePreviewModal from '@/components/FilePreviewModal.vue'
import DownloadToast from '@/components/DownloadToast.vue'
import type { Session } from '@/services/xconn'
import { downloadFile, type DownloadProgressState } from '@/utils/fileDownload'
import { getFilePreviewType } from '@/utils/fileTypes'

// The Files app on a page of its own: the web app's /machine/:realm/files, and all of
// files.deskconn.com (files/). The desktop shows the same EmbeddedDesktopFiles in a window.

type PreviewEntry = { path: string; name: string; size: number }

const route = useRoute()

const realm = computed(() => String(route.params.realm || ''))
const desktopName = computed(() => {
  const queryName = route.query.name
  return typeof queryName === 'string' ? queryName : undefined
})
const initialPath = computed(() => {
  const p = route.query.path
  return typeof p === 'string' ? p : undefined
})

// With no windows here, a preview opens over the page, as a download does what can't be previewed.
const preview = shallowRef<{ session: Session; entry: PreviewEntry; entries: PreviewEntry[] } | null>(null)
const previewTitle = ref('')
const downloadProgress = ref<DownloadProgressState | null>(null)

function onPreviewFile(session: Session, entry: PreviewEntry, entries: PreviewEntry[]) {
  if (getFilePreviewType(entry.name) === 'none') {
    downloadFile(session, realm.value, entry, downloadProgress)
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
      :desktop-name="desktopName"
      :initial-path="initialPath"
      focused
      @preview-file="onPreviewFile"
    />
  </div>

  <div v-if="preview" class="file-preview-overlay" role="dialog" :aria-label="previewTitle">
    <div class="file-preview-bar">
      <span class="file-preview-title">{{ previewTitle }}</span>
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
      focused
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

.file-preview-close {
  border: none;
  background: none;
  font-size: 1.1rem;
  padding: 0.35rem 0.6rem;
  border-radius: 6px;
  cursor: pointer;
}

.file-preview-close:hover {
  background: #f1f5f9;
}
</style>
