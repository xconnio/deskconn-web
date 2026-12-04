<script setup lang="ts">
import { ref, watch } from 'vue'

import { listShares, revokeShare, type Share } from '@/services/shares'
import { useAuthStore } from '@/stores/auth'
import { useSettingsStore } from '@/stores/settings'
import { formatSize } from '@/utils/fileTypes'

const settingsStore = useSettingsStore()
const authStore = useAuthStore()

const shares = ref<Share[] | null>(null)
const sharesError = ref('')
const STATUS: Record<Share['status'], string> = {
  available: 'Active',
  not_yet: 'Not yet open',
  expired: 'Expired',
  exhausted: 'Used up',
  revoked: 'Stopped',
}

async function loadShares() {
  if (!authStore.session) return
  sharesError.value = ''
  try {
    shares.value = await listShares(authStore.session)
  } catch (err) {
    sharesError.value = err instanceof Error ? err.message : String(err)
  }
}

async function stop(share: Share) {
  if (!authStore.session) return
  try {
    await revokeShare(authStore.session, share.id)
    await loadShares()
  } catch (err) {
    sharesError.value = err instanceof Error ? err.message : String(err)
  }
}

function who(share: Share) {
  return share.recipients.length ? share.recipients.join(', ') : 'Anyone with the link'
}

// On a page opened directly, the session comes after the page mounts: load once it's there.
watch(() => authStore.session, (session) => session && loadShares(), { immediate: true })
</script>

<template>
  <div class="container py-0">
    <div class="row justify-content-center">
      <div class="col-lg-10">
        <h6 class="discord-group-heading">Preferences</h6>

        <div class="discord-row">
          <div class="discord-row-value">Single click to open</div>
          <div class="form-check form-switch mb-0">
            <input
              class="form-check-input settings-toggle"
              type="checkbox"
              role="switch"
              id="singleClickToggle"
              :checked="settingsStore.singleClickOpen"
              @change="settingsStore.setSingleClickOpen(($event.target as HTMLInputElement).checked)"
            />
            <label class="form-check-label visually-hidden" for="singleClickToggle">
              Single click to open
            </label>
          </div>
        </div>

        <template v-if="authStore.session">
          <h6 class="discord-group-heading mt-4">Shares</h6>
          <p v-if="sharesError" class="text-danger small">{{ sharesError }}</p>
          <p v-else-if="!shares" class="text-muted small">Loading…</p>
          <p v-else-if="!shares.length" class="text-muted small">
            Nothing shared yet. Share a file or folder from its menu in Files.
          </p>
          <div v-for="share in shares" :key="share.id" class="discord-row">
            <div class="share-what">
              <div class="discord-row-value text-truncate">
                <i class="bi me-1" :class="share.content_type === 'folder' ? 'bi-folder' : share.content_type === 'secret' ? 'bi-lock' : 'bi-file-earmark'"></i>
                {{ share.name }}
              </div>
              <div class="small text-muted text-truncate">
                {{ share.desktop_name }}
                <template v-if="share.size !== null && share.content_type !== 'secret'"> · {{ formatSize(share.size) }}</template>
                · {{ who(share) }}
              </div>
              <div class="small text-muted">
                {{ STATUS[share.status] }}
                <template v-if="share.status === 'available'"> until {{ new Date(share.not_after).toLocaleString() }}</template>
                · {{ share.downloads }}{{ share.max_downloads ? ` of ${share.max_downloads}` : '' }} downloads
              </div>
            </div>
            <!-- By revoked_at, not status: a share whose sharer lost admin shows as stopped, but would
                 work again if they got it back. -->
            <button
              v-if="!share.revoked_at && share.status !== 'expired'"
              class="btn btn-sm btn-outline-danger flex-shrink-0"
              type="button"
              @click="stop(share)"
            >
              Stop sharing
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.share-what {
  min-width: 0;
}

.settings-toggle {
  width: 3rem;
  height: 1.6rem;
  cursor: pointer;
}
</style>
