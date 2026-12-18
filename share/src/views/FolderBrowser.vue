<script setup lang="ts">
// A shared folder, browsed live as the Files app browses a machine: one folder at a time, its
// entries shown as the sender's computer reads them, with thumbnails, previews of images, video and
// audio, and each file streamed to disk as it's saved. Nothing outside the shared folder is
// reachable: the machine refuses any path that isn't in it.
import { computed, onMounted, reactive, ref, shallowRef, triggerRef } from 'vue'

import { iconClassForEntry, iconStyleForEntry } from '@/utils/entryIcons'
import { getFilePreviewType } from '@/utils/fileTypes'

import { save, type Progress } from '../lib/download'
import { formatSize } from '../lib/format'
import { isReadable, previewOf } from '../lib/media'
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

// As the Files app draws them.
function iconOf(entry: ShareEntry) {
  const named = { name: nameOf(entry), is_dir: entry.is_dir }
  return { icon: iconClassForEntry(named), style: iconStyleForEntry(named) }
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

// Previewed when the Files app would, or when it reads as text; otherwise saved. Looking costs
// nothing: the download was counted once, when the folder was opened.
async function open(entry: ShareEntry) {
  if (entry.is_dir) return go(entry.rel_path)
  const name = nameOf(entry)
  if (previewOf(name)) {
    const files = visible.value.filter((e) => !e.is_dir && previewOf(nameOf(e)))
    preview.value = {
      files: files.map((e) => ({ relPath: e.rel_path, name: nameOf(e), size: e.size })),
      start: files.indexOf(entry),
    }
    return
  }
  const readable = await isReadable(props.machine, entry.rel_path, entry.size).catch(() => false)
  if (!readable) return saveFile(entry)
  preview.value = { files: [{ relPath: entry.rel_path, name, size: entry.size, kind: 'text' }], start: 0 }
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
    <nav class="breadcrumb-strip" aria-label="Folder">
      <template v-for="(crumb, i) in crumbs" :key="crumb.path">
        <span v-if="i > 0" class="breadcrumb-sep" aria-hidden="true">/</span>
        <button
          type="button"
          class="breadcrumb-chip"
          :class="{ 'breadcrumb-chip-current': i === crumbs.length - 1 }"
          :aria-current="i === crumbs.length - 1 ? 'page' : undefined"
          @click="i < crumbs.length - 1 && go(crumb.path)"
        >
          <i v-if="i === 0" class="bi bi-house" aria-hidden="true"></i>{{ crumb.name }}
        </button>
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

    <div v-if="entries.length" class="entry-list">
      <button
        v-for="entry in visible"
        :key="entry.rel_path"
        type="button"
        class="entry-row"
        :disabled="!entry.is_dir && !!saving"
        @click="open(entry)"
      >
        <span class="entry-main">
          <span
            class="entry-icon"
            :class="{ 'entry-icon--thumb': thumbnails.get(entry.rel_path) }"
            :style="thumbnails.get(entry.rel_path) ? undefined : iconOf(entry).style"
          >
            <img v-if="thumbnails.get(entry.rel_path)" class="entry-thumb" :src="thumbnails.get(entry.rel_path)" alt="" />
            <i v-else class="bi" :class="iconOf(entry).icon" aria-hidden="true"></i>
          </span>
          <span class="entry-name">{{ nameOf(entry) }}</span>
        </span>
        <span class="entry-size">{{ entry.is_dir ? 'Folder' : formatSize(entry.size) }}</span>
      </button>
    </div>
    <button v-if="entries.length > shown" type="button" @click="showMore">
      Show more ({{ entries.length - shown }} left)
    </button>

    <MediaPreview v-if="preview" :machine="machine" :files="preview.files" :start="preview.start" @close="preview = null" />
  </div>
</template>

<style scoped>
/* The Files app's folder view (EmbeddedDesktopFiles.vue), in this site's colours. */
.breadcrumb-strip {
  display: flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
  margin-bottom: 12px;
  scrollbar-width: none;
}

.breadcrumb-sep {
  color: var(--muted);
  font-size: 0.85rem;
  flex-shrink: 0;
  user-select: none;
  padding: 0 2px;
}

.breadcrumb-chip {
  min-height: 0;
  border: 0;
  border-radius: 6px;
  padding: 4px 6px;
  background: transparent;
  color: var(--muted);
  font-weight: 600;
  font-size: 0.875rem;
  white-space: nowrap;
}

.breadcrumb-chip .bi {
  margin-right: 4px;
}

.breadcrumb-chip-current {
  color: var(--text);
  font-weight: 700;
  cursor: default;
}

@media (hover: hover) {
  .breadcrumb-chip:not(.breadcrumb-chip-current):hover {
    background: var(--soft);
    color: var(--text);
  }
}

.entry-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 16px;
}

.entry-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  width: 100%;
  min-height: 0;
  text-align: left;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: var(--card);
  padding: 15px 16px;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

@media (hover: hover) {
  .entry-row:not(:disabled):hover {
    border-color: color-mix(in srgb, var(--text) 20%, transparent);
    box-shadow: 0 10px 24px rgb(71 85 105 / 0.08);
  }
}

.entry-main {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: 1;
  min-width: 0;
}

.entry-icon {
  width: 42px;
  height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
  font-size: 1.15rem;
  flex: 0 0 auto;
}

.entry-icon--thumb {
  background: #111;
  overflow: hidden;
}

.entry-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.entry-name {
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entry-size {
  color: var(--muted);
  font-size: 0.9rem;
  white-space: nowrap;
  flex-shrink: 0;
}

/* The Files app's icon grid, on wider screens. */
@media (min-width: 768px) {
  .entry-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(108px, 1fr));
    gap: 3px;
  }

  .entry-row {
    flex-direction: column;
    justify-content: flex-start;
    padding: 13px 6px 11px;
    gap: 8px;
    border: 1.5px solid transparent;
    border-radius: 10px;
    background: transparent;
    text-align: center;
  }

  .entry-main {
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  .entry-icon {
    width: 52px;
    height: 52px;
    font-size: 1.65rem;
    border-radius: 12px;
  }

  .entry-name {
    font-size: 0.69rem;
    font-weight: 600;
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    line-height: 1.35;
    max-width: 100%;
    word-break: break-word;
  }

  .entry-size {
    display: none;
  }
}

@media (min-width: 768px) and (hover: hover) {
  .entry-row:not(:disabled):hover {
    background: var(--soft);
    border-color: var(--line);
    box-shadow: none;
  }
}
</style>
