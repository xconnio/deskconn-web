<script setup lang="ts">
// A shared folder, browsed live as the Files app browses a machine: one folder at a time, its
// entries shown as the sender's computer reads them, with thumbnails, previews of images, video and
// audio, and each file streamed to disk as it's saved. Nothing outside the shared folder is
// reachable: the machine refuses any path that isn't in it.
import { computed, onMounted, reactive, ref, shallowRef, triggerRef } from 'vue'

import { getFilePreviewType } from '@/utils/fileTypes'

import { save, type Progress } from '../lib/download'
import { formatSize } from '../lib/format'
import { previewOf } from '../lib/media'
import { messageFor } from '../lib/messages'
import type { Machine } from '../lib/share'
import { MAX_THUMBNAILS, type ShareEntry } from '../lib/shareStream'
import MediaPreview, { type PreviewFile } from './MediaPreview.vue'

// Not looked up again after a file: the share may now be used up, but this download goes on.
// withThumbnails: false for a share with a download limit, which the machine gives none.
const props = defineProps<{ machine: Machine; name: string; withThumbnails: boolean }>()

// Entries are shown this many at a time: a folder may hold hundreds of thousands.
const PAGE = 300

const path = ref(props.name)
// Not deeply reactive: a big folder's entries are only ever added to, then sorted once.
const entries = shallowRef<ShareEntry[]>([])
const listing = ref(false)
const shown = ref(PAGE)
const error = ref('')
const thumbnails = reactive(new Map<string, string>())
const saving = ref<{ name: string; progress: Progress | null } | null>(null)
const preview = ref<{ files: PreviewFile[]; start: number } | null>(null)
// Which listing is current: a stale one's batches and thumbnails are dropped.
let generation = 0
let asked = new Set<string>()

const crumbs = computed(() => {
  const parts = path.value.split('/')
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))
})
const visible = computed(() => entries.value.slice(0, shown.value))

const percent = computed(() => {
  const p = saving.value?.progress
  return p && p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : null
})

function nameOf(entry: ShareEntry) {
  return entry.rel_path.slice(entry.rel_path.lastIndexOf('/') + 1)
}

const ICONS = { image: '🖼️', video: '🎞️', audio: '🎵' }

function iconOf(entry: ShareEntry) {
  if (entry.is_dir) return '📁'
  const preview = previewOf(nameOf(entry))
  return preview ? ICONS[preview] : '📄'
}

function byKindThenName(a: ShareEntry, b: ShareEntry) {
  return Number(b.is_dir) - Number(a.is_dir) || nameOf(a).localeCompare(nameOf(b))
}

// Images, videos and PDFs get thumbnails, as in the Files app.
function hasThumbnail(entry: ShareEntry) {
  return props.withThumbnails && !entry.is_dir && ['image', 'video', 'pdf'].includes(getFilePreviewType(nameOf(entry)))
}

async function fail(err: unknown) {
  error.value = messageFor(err)
  await props.machine.failed()
}

async function go(to: string) {
  const mine = ++generation
  error.value = ''
  path.value = to
  entries.value = []
  shown.value = PAGE
  thumbnails.clear()
  asked = new Set()
  listing.value = true
  try {
    await (await props.machine.get()).list(to, (batch) => {
      if (mine !== generation) return
      entries.value.push(...batch)
      triggerRef(entries)
    })
    if (mine !== generation) return
    entries.value.sort(byKindThenName)
    triggerRef(entries)
    void fetchThumbnails()
  } catch (err) {
    if (mine === generation) await fail(err)
  } finally {
    if (mine === generation) listing.value = false
  }
}

// Thumbnails of what's shown and not yet asked for, a request at a time. They're optional: a
// failure just leaves the icons.
async function fetchThumbnails() {
  const mine = generation
  const wanted = visible.value.filter((e) => hasThumbnail(e) && !asked.has(e.rel_path)).map((e) => e.rel_path)
  wanted.forEach((p) => asked.add(p))
  for (let i = 0; i < wanted.length && mine === generation; i += MAX_THUMBNAILS) {
    try {
      await (await props.machine.get()).thumbnails(wanted.slice(i, i + MAX_THUMBNAILS), (relPath, jpeg) => {
        if (mine === generation) thumbnails.set(relPath, `data:image/jpeg;base64,${jpeg}`)
      })
    } catch {
      return
    }
  }
}

function showMore() {
  shown.value += PAGE
  if (!listing.value) void fetchThumbnails()
}

function open(entry: ShareEntry) {
  if (entry.is_dir) return go(entry.rel_path)
  if (!previewOf(nameOf(entry))) return saveFile(entry)
  const files = visible.value.filter((e) => !e.is_dir && previewOf(nameOf(e)))
  preview.value = {
    files: files.map((e) => ({ relPath: e.rel_path, name: nameOf(e), size: e.size })),
    start: files.indexOf(entry),
  }
}

async function saveFile(entry: ShareEntry) {
  error.value = ''
  saving.value = { name: nameOf(entry), progress: null }
  try {
    const download = await props.machine.get()
    // Its size now, not the listing's: a file that grew since would be saved cut short.
    const size = await download.size(entry.rel_path)
    await save(nameOf(entry), size, await download.read(entry.rel_path, 0, size), (p) => {
      if (saving.value) saving.value.progress = p
    })
  } catch (err) {
    await fail(err)
  } finally {
    saving.value = null
  }
}

onMounted(() => go(path.value))
</script>

<template>
  <div class="browser">
    <nav class="crumbs" aria-label="Folder">
      <template v-for="(crumb, i) in crumbs" :key="crumb.path">
        <span v-if="i > 0" class="muted" aria-hidden="true">/</span>
        <button v-if="i < crumbs.length - 1" type="button" class="link" @click="go(crumb.path)">
          {{ crumb.name }}
        </button>
        <span v-else aria-current="page">{{ crumb.name }}</span>
      </template>
    </nav>

    <p v-if="error" class="error" role="alert">
      {{ error }}
      <button type="button" class="link" @click="go(path)">Try again</button>
    </p>

    <div v-if="saving" class="progress" aria-live="polite">
      <progress :value="percent ?? undefined" max="100" />
      <span class="muted">
        {{ saving.name }} ·
        {{ saving.progress ? formatSize(saving.progress.received) : 'Connecting to the sender’s computer…' }}
        <template v-if="percent !== null"> · {{ percent }}%</template>
      </span>
    </div>

    <p v-if="listing" class="muted small" aria-live="polite">
      Reading the folder… {{ entries.length ? `${entries.length} so far` : '' }}
    </p>
    <p v-else-if="!error && entries.length === 0" class="muted">This folder is empty.</p>

    <ul v-if="entries.length" class="entries">
      <li v-for="entry in visible" :key="entry.rel_path">
        <button type="button" :disabled="!entry.is_dir && !!saving" @click="open(entry)">
          <img v-if="thumbnails.get(entry.rel_path)" class="thumb" :src="thumbnails.get(entry.rel_path)" alt="" />
          <span v-else class="icon" aria-hidden="true">{{ iconOf(entry) }}</span>
          <span class="what">{{ nameOf(entry) }}</span>
          <span v-if="!entry.is_dir" class="muted small">{{ formatSize(entry.size) }}</span>
        </button>
      </li>
    </ul>
    <button v-if="entries.length > shown" type="button" @click="showMore">
      Show more ({{ entries.length - shown }} left)
    </button>

    <MediaPreview v-if="preview" :machine="machine" :files="preview.files" :start="preview.start" @close="preview = null" />
  </div>
</template>
