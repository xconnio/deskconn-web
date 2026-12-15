<script setup lang="ts">
import { computed } from 'vue'

import { formatSize } from '@/utils/fileTypes'
import type { DownloadProgressState } from '@/utils/fileDownload'

// An upload counts bytes as `sent`, a download as `received`.
type UploadProgressState = Omit<DownloadProgressState, 'received'> & { sent: number }

const props = defineProps<{ progress: DownloadProgressState | UploadProgressState | null; title?: string }>()

const isUpload = computed(() => !!props.progress && 'sent' in props.progress)
const done = computed(() => {
  const p = props.progress
  if (!p) return 0
  return 'sent' in p ? p.sent : p.received
})
</script>

<template>
  <Teleport to="body">
    <Transition name="dl-toast">
      <div v-if="progress" class="dl-toast" :class="{ 'dl-toast--upload': isUpload }">
        <div class="dl-toast-header">
          <i class="bi dl-toast-icon" :class="isUpload ? 'bi-cloud-upload' : 'bi-download'"></i>
          <span class="dl-toast-title">{{ title ?? (isUpload ? 'Uploading' : 'Downloading') }}</span>
          <button class="dl-toast-cancel" title="Cancel" aria-label="Cancel" @click="progress.cancel()">
            <i class="bi bi-x-lg"></i>
          </button>
        </div>
        <div class="dl-toast-name">{{ progress.name }}</div>
        <div class="dl-progress-bar-wrap">
          <div
            class="dl-progress-bar"
            :style="{ transform: `scaleX(${progress.total > 0 ? Math.min(1, done / progress.total) : 0})` }"
          ></div>
        </div>
        <div class="dl-toast-meta">
          <span>{{ formatSize(done) }} / {{ progress.total > 0 ? formatSize(progress.total) : '…' }}</span>
          <span>{{ progress.speed > 0 ? `${formatSize(Math.round(progress.speed))}/s` : '…' }}</span>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dl-toast {
  position: fixed;
  bottom: 1.25rem;
  right: 1.25rem;
  width: 280px;
  background: #1e293b;
  border-radius: 12px;
  padding: 0.85rem 1rem;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  z-index: 3000;
}
/* An upload running beside a download sits above its toast. */
body:has(> .dl-toast:not(.dl-toast--upload)) > .dl-toast--upload { bottom: 8.25rem; }
.dl-toast-header { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.3rem; }
.dl-toast-icon { color: var(--theme-accent-light); font-size: 0.9rem; }
.dl-toast-title { font-size: 0.8rem; font-weight: 700; color: #f1f5f9; flex: 1; }
.dl-toast-cancel { background: transparent; border: 0; color: #94a3b8; font-size: 0.8rem; cursor: pointer; padding: 0; display: flex; }
.dl-toast-cancel:hover { color: #f1f5f9; }
.dl-toast-name { font-size: 0.75rem; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-bottom: 0.5rem; }
.dl-progress-bar-wrap { height: 4px; background: #334155; border-radius: 2px; margin-bottom: 0.35rem; overflow: hidden; }
.dl-progress-bar { height: 100%; background: var(--theme-accent-light); transform-origin: left; transition: transform 0.3s ease; }
.dl-toast-meta { display: flex; justify-content: space-between; font-size: 0.72rem; color: #94a3b8; }
</style>
