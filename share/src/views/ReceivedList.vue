<script setup lang="ts">
import { onMounted, ref } from 'vue'

import type { Login } from '../lib/auth'
import { formatDate, formatSize } from '../lib/format'
import { messageFor } from '../lib/messages'
import { LOGIN_EXPIRED, received, type ShareInfo } from '../lib/share'
import { ShareError } from '../lib/shareStream'
import ShareIcon from './ShareIcon.vue'

const props = defineProps<{ login: Login }>()
const emit = defineEmits<{ signedOut: [] }>()

const shares = ref<ShareInfo[] | null>(null)
const error = ref('')

const STATUS: Record<string, string> = {
  not_yet: 'Not yet available',
  expired: 'Expired',
  exhausted: 'Used up',
  revoked: 'No longer shared',
}

async function load() {
  error.value = ''
  try {
    shares.value = await received(props.login)
  } catch (err) {
    // The login key expired or was removed: sign in again.
    if (err instanceof ShareError && err.uri === LOGIN_EXPIRED) return emit('signedOut')
    error.value = messageFor(err)
  }
}

onMounted(load)
</script>

<template>
  <p v-if="error" class="error" role="alert">
    {{ error }} <button class="link" type="button" @click="load">Try again</button>
  </p>
  <p v-else-if="!shares" class="muted">Loading…</p>
  <p v-else-if="!shares.length" class="muted">Nothing has been shared with you yet.</p>

  <ul v-else class="shares">
    <li v-for="share in shares" :key="share.id">
      <a class="share" :href="`/s/${share.id}`" :class="{ dim: share.status !== 'available' }">
        <ShareIcon :type="share.content_type" :name="share.name" />
        <span class="what">
          <strong>{{ share.name }}</strong>
          <span class="muted small">
            from {{ share.sender_name || share.sender_email }}
            <template v-if="share.size !== null && share.content_type !== 'secret'"> · {{ formatSize(share.size) }}</template>
          </span>
          <span class="muted small">{{ STATUS[share.status] ?? `Until ${formatDate(share.not_after)}` }}</span>
        </span>
        <i class="bi bi-chevron-right muted" aria-hidden="true"></i>
      </a>
    </li>
  </ul>
</template>
