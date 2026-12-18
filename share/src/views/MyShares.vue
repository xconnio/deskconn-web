<script setup lang="ts">
import { ApplicationError } from '@xconnio/xconn'
import { onMounted, ref } from 'vue'

import type { Share } from '@/services/shares'

import type { Login } from '../lib/auth'
import { config } from '../lib/connection'
import { formatDate, formatSize } from '../lib/format'
import { messageFor } from '../lib/messages'
import { LOGIN_EXPIRED, mine, revoke } from '../lib/share'
import { ShareError } from '../lib/shareStream'
import ShareIcon from './ShareIcon.vue'

const props = defineProps<{ login: Login }>()
const emit = defineEmits<{ signedOut: [] }>()

const shares = ref<Share[] | null>(null)
const error = ref('')
// A router from before this page lets this site's key only look shares up.
const refused = ref(false)

const STATUS: Record<string, string> = {
  not_yet: 'Not yet open',
  expired: 'Expired',
  exhausted: 'Used up',
  revoked: 'Revoked',
}

const dialog = ref<HTMLDialogElement | null>(null)
const revoking = ref<Share | null>(null)
const busy = ref(false)
const revokeError = ref('')

function failed(err: unknown): string {
  // The login key expired or was removed: sign in again.
  if (err instanceof ShareError && err.uri === LOGIN_EXPIRED) emit('signedOut')
  refused.value = err instanceof ApplicationError && /(not_authorized|authorization_failed)$/.test(err.message)
  return refused.value ? 'Your shares can’t be managed from here yet.' : messageFor(err)
}

async function load() {
  error.value = ''
  try {
    shares.value = await mine(props.login)
  } catch (err) {
    error.value = failed(err)
  }
}

function ask(share: Share) {
  revoking.value = share
  revokeError.value = ''
  dialog.value?.showModal()
}

async function confirm() {
  const share = revoking.value
  if (!share) return
  busy.value = true
  revokeError.value = ''
  try {
    await revoke(props.login, share.id)
  } catch (err) {
    revokeError.value = failed(err)
    return
  } finally {
    busy.value = false
  }
  // Revoked, whether or not the list can be read again.
  Object.assign(share, { status: 'revoked', revoked_at: new Date().toISOString() })
  dialog.value?.close()
}

function details(share: Share): string {
  const size = share.size !== null && share.content_type !== 'secret' ? formatSize(share.size) : ''
  const who = share.recipients.length ? share.recipients.join(', ') : 'Anyone with the link'
  return [who, share.desktop_name, size].filter(Boolean).join(' · ')
}

function usage(share: Share): string {
  const limit = share.max_downloads ? ` of ${share.max_downloads}` : ''
  const unit = (share.max_downloads ?? share.downloads) === 1 ? 'download' : 'downloads'
  return `${STATUS[share.status] ?? `Until ${formatDate(share.not_after)}`} · ${share.downloads}${limit} ${unit}`
}

onMounted(load)
</script>

<template>
  <p v-if="error" class="error" role="alert">
    {{ error }}
    <a v-if="refused" :href="config.WEB_APP_URL">Use Settings in Deskconn</a>
    <button v-else class="link" type="button" @click="load">Try again</button>
  </p>
  <p v-else-if="!shares" class="muted">Loading…</p>
  <p v-else-if="!shares.length" class="muted">
    You haven’t shared anything yet. Share a file or folder from its menu in <a :href="config.WEB_APP_URL">Deskconn</a>.
  </p>

  <ul v-else class="shares">
    <li v-for="share in shares" :key="share.id" class="share" :class="{ dim: share.status !== 'available' }">
      <ShareIcon :type="share.content_type" :name="share.name" />
      <span class="what">
        <strong>{{ share.name }}</strong>
        <span class="muted small">{{ details(share) }}</span>
        <span class="muted small">{{ usage(share) }}</span>
      </span>
      <!-- By revoked_at, not status: a share whose sharer lost admin shows as revoked, but would work
           again if they got it back. -->
      <button
        v-if="!share.revoked_at && share.status !== 'expired'"
        type="button"
        class="danger"
        :aria-label="`Revoke ${share.name}`"
        @click="ask(share)"
      >
        Revoke
      </button>
    </li>
  </ul>

  <dialog ref="dialog" class="dialog" aria-labelledby="revoke-title" @cancel="busy && $event.preventDefault()">
    <h2 id="revoke-title">Revoke “{{ revoking?.name }}”?</h2>
    <p>Nobody will be able to open it again, and this can’t be undone. Copies already downloaded stay where they are.</p>
    <p v-if="revokeError" class="error" role="alert">{{ revokeError }}</p>
    <div class="actions">
      <button type="button" :disabled="busy" @click="dialog?.close()">Cancel</button>
      <button type="button" class="danger-fill" :disabled="busy" @click="confirm">{{ busy ? 'Revoking…' : 'Revoke' }}</button>
    </div>
  </dialog>
</template>
