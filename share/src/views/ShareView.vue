<script setup lang="ts">
import { ApplicationError } from '@xconnio/xconn'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { save, type Progress } from '../lib/download'
import { formatDate, formatSize } from '../lib/format'
import { messageFor } from '../lib/messages'
import { maxPreview, previewOf } from '../lib/media'
import { LOGIN_EXPIRED, Machine, ShareVisit, type Access, type ShareInfo } from '../lib/share'
import { ShareError } from '../lib/shareStream'
import FolderBrowser from './FolderBrowser.vue'
import MediaPreview from './MediaPreview.vue'

const props = defineProps<{ access: Access }>()
const emit = defineEmits<{ signedOut: [] }>()

type State = 'loading' | 'ready' | 'downloading' | 'done' | 'failed'
const state = ref<State>('loading')
const error = ref('')
const info = ref<ShareInfo | null>(null)
const secret = ref<string | null>(null)
const progress = ref<Progress | null>(null)
const copied = ref(false)
// The file's size as the machine reports it now: it may have been edited since it was shared.
const previewSize = ref<number | null>(null)
let visit: ShareVisit | null = null
// One connection to the machine for the page: previewing, then downloading, is one download.
const machine = new Machine(() => visit!)
// Connected to the machine as the page opens: only opening the share's content counts a download.
const link = ref<'connecting' | 'connected' | 'failed'>('connecting')
const linkError = ref('')

function connectMachine() {
  link.value = 'connecting'
  machine.get().then(
    () => (link.value = 'connected'),
    (err) => {
      linkError.value = messageFor(err)
      link.value = 'failed'
    },
  )
}

// By its name only: looking at its content would open the connection, which counts a download.
const canPreview = computed(() => {
  const i = info.value
  const type = i?.content_type === 'file' && i.size !== null ? previewOf(i.name) : null
  return !!type && (type === 'audio' || type === 'video' || i!.size! <= maxPreview(type))
})

const UNAVAILABLE: Record<string, string> = {
  revoked: 'The sender has stopped sharing this.',
  expired: 'This share has expired.',
  exhausted: 'This share has been downloaded as many times as the sender allowed.',
}

const blocked = computed(() => {
  const i = info.value
  if (!i) return ''
  if (i.status === 'not_yet') return `This share opens ${formatDate(i.not_before!)}.`
  return UNAVAILABLE[i.status] ?? ''
})

const percent = computed(() => {
  const p = progress.value
  return p && p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : null
})

const remaining = computed(() => {
  const i = info.value
  return i?.max_downloads ? Math.max(0, i.max_downloads - i.downloads) : null
})

async function load() {
  state.value = 'loading'
  error.value = ''
  try {
    visit = await ShareVisit.start(props.access)
    info.value = visit.info
    state.value = 'ready'
    if (!blocked.value) connectMachine()
  } catch (err) {
    if (err instanceof ShareError && err.uri === LOGIN_EXPIRED) return emit('signedOut')
    error.value = messageFor(err)
    // A named share looks missing to anyone it isn't for: most likely, another of their accounts.
    if ('login' in props.access && err instanceof ApplicationError && err.message.endsWith('share_not_found')) {
      error.value = `This share isn’t for ${props.access.login.email}, or it’s been deleted. If it was sent to another email of yours, sign out and sign in with that one.`
    }
    state.value = 'failed'
  }
}

async function preview() {
  error.value = ''
  try {
    previewSize.value = await (await machine.get()).with(async (share) => share.content.size)
  } catch (err) {
    error.value = messageFor(err)
    await machine.failed()
    connectMachine()
  }
}

async function download() {
  if (!visit) return
  state.value = 'downloading'
  error.value = ''
  progress.value = null
  try {
    await (await machine.get()).with(async (share) => {
      const { content } = share
      if (content.content_type === 'secret') secret.value = content.secret ?? ''
      else await save(content.name, content.size, share.read(content.name, 0, content.size), (p) => (progress.value = p))
    })
    state.value = 'done'
  } catch (err) {
    error.value = messageFor(err)
    state.value = 'ready'
    await machine.failed()
    connectMachine()
  }
  // The download was counted, and may have used the share up: look again, quietly.
  const fresh = await ShareVisit.start(props.access).catch(() => null)
  if (fresh) {
    visit = fresh
    info.value = fresh.info
  }
}

async function copySecret() {
  await navigator.clipboard.writeText(secret.value ?? '')
  copied.value = true
  setTimeout(() => (copied.value = false), 2000)
}

onMounted(load)
onBeforeUnmount(() => machine.reset())
</script>

<template>
  <section class="card" aria-live="polite">
    <template v-if="state === 'loading'">
      <p class="muted">Looking up the share…</p>
    </template>

    <template v-else-if="state === 'failed'">
      <h1>Can’t open this share</h1>
      <p>{{ error }}</p>
      <button type="button" @click="load">Try again</button>
    </template>

    <template v-else-if="info">
      <p class="muted from">
        {{ info.sender_name || info.sender_email }} shared
        {{ info.content_type === 'secret' ? 'a secret' : info.content_type === 'folder' ? 'a folder' : 'a file' }}
      </p>
      <h1 class="name">
        <span class="icon" aria-hidden="true">{{ info.content_type === 'secret' ? '🔒' : info.content_type === 'folder' ? '📁' : '📄' }}</span>
        {{ info.name }}
      </h1>
      <dl class="facts">
        <template v-if="info.size !== null && info.content_type !== 'secret'">
          <dt>Size</dt>
          <dd>{{ formatSize(info.size) }}</dd>
        </template>
        <dt>Available until</dt>
        <dd>{{ formatDate(info.not_after) }}</dd>
        <template v-if="remaining !== null">
          <dt>Downloads left</dt>
          <dd>{{ remaining }}</dd>
        </template>
      </dl>

      <div v-if="secret !== null" class="secret">
        <pre>{{ secret }}</pre>
        <button type="button" @click="copySecret">{{ copied ? 'Copied' : 'Copy' }}</button>
        <p class="muted">This won’t be shown again once you leave the page.</p>
      </div>

      <!-- A one-time download just done: the share is used up now, by this download. -->
      <p v-else-if="blocked && state === 'done'" class="ok">Downloaded. Check your downloads folder.</p>
      <p v-else-if="blocked" class="notice">{{ blocked }}</p>

      <template v-else>
        <p v-if="info.online === false && info.content_type === 'folder'" class="notice">
          The sender’s computer is offline. It has to be on and connected for you to download this.
        </p>
        <FolderBrowser
          v-if="info.content_type === 'folder'"
          :machine="machine"
          :name="info.name"
          :with-thumbnails="info.max_downloads === null"
        />

        <template v-else>
        <p v-if="error" class="error" role="alert">{{ error }}</p>

        <div v-if="state === 'downloading'" class="progress">
          <progress :value="percent ?? undefined" max="100" />
          <span class="muted">
            {{ progress ? formatSize(progress.received) : 'Connecting to the sender’s computer…' }}
            <template v-if="percent !== null"> · {{ percent }}%</template>
          </span>
        </div>
        <p v-else-if="state === 'done'" class="ok">Downloaded. Check your downloads folder.</p>
        <p v-else-if="link === 'connecting'" class="muted">Connecting to the sender’s computer…</p>
        <p v-else-if="link === 'connected'" class="ok">
          Connected to the sender’s computer: ready to {{ info.content_type === 'secret' ? 'reveal' : 'download' }}.
        </p>
        <template v-else>
          <p class="error" role="alert">{{ linkError }}</p>
          <button type="button" class="wide" @click="connectMachine">Try again</button>
        </template>

        <button
          type="button"
          class="primary"
          :disabled="link !== 'connected' || state === 'downloading'"
          @click="download"
        >
          {{
            info.content_type === 'secret' ? 'Reveal secret' : state === 'done' ? 'Download again' : 'Download'
          }}
        </button>
        <button v-if="canPreview" type="button" class="wide" :disabled="link !== 'connected'" @click="preview">Preview</button>
        <MediaPreview
          v-if="previewSize !== null"
          :machine="machine"
          :files="[{ relPath: info.name, name: info.name, size: previewSize }]"
          :start="0"
          @close="previewSize = null"
        />
        <p v-if="info.content_type === 'secret' && info.max_downloads === 1" class="muted">
          It can be revealed once.
        </p>
        </template>
      </template>
    </template>
  </section>
</template>
