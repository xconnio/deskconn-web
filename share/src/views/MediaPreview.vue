<script setup lang="ts">
// A file of the share, shown over the page as the Files app's preview shows it: images step
// through their folder's other images (arrows, ← →), media plays and seeks, PDFs show in the
// browser's viewer, and text as it is.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { save } from '../lib/download'
import { formatSize } from '../lib/format'
import { blobUrl, maxPreview, mediaUrl, previewOf, textOf, type Preview } from '../lib/media'
import { messageFor } from '../lib/messages'
import type { Machine } from '../lib/share'

export interface PreviewFile {
  relPath: string
  name: string
  size: number
  // When its content, not its name, showed what it is: text.
  kind?: Preview
}

const props = defineProps<{ machine: Machine; files: PreviewFile[]; start: number }>()
const emit = defineEmits<{ close: [] }>()

const index = ref(props.start)
const file = computed(() => props.files[index.value]!)
const type = computed(() => file.value.kind ?? previewOf(file.value.name))
const text = ref<string | null>(null)
const url = ref('')
const error = ref('')
const saving = ref(false)
let stop: (() => void) | null = null

// Only images are stepped through: the others' order among them is the folder's.
const images = computed(() => props.files.map((f, i) => ({ f, i })).filter(({ f }) => previewOf(f.name) === 'image'))
const at = computed(() => images.value.findIndex(({ i }) => i === index.value))
const prev = computed(() => (type.value === 'image' && at.value > 0 ? images.value[at.value - 1]!.i : null))
const next = computed(() => (type.value === 'image' && at.value >= 0 ? (images.value[at.value + 1]?.i ?? null) : null))

function release() {
  stop?.()
  stop = null
  url.value = ''
  text.value = null
}

// The file's size now: a folder's listing may be out of date, and a file that grew would be
// shown, played or saved cut short.
async function sizeNow(relPath: string): Promise<number> {
  return (await props.machine.get()).size(relPath)
}

async function load() {
  release()
  error.value = ''
  const { relPath, name } = file.value
  const shown = index.value
  try {
    const size = await sizeNow(relPath)
    if (shown !== index.value) return
    const kind = type.value!
    if (kind !== 'audio' && kind !== 'video' && size > maxPreview(kind)) {
      throw new Error(`It’s over ${formatSize(maxPreview(kind))}: download it instead.`)
    }
    if (kind === 'text') {
      const content = await textOf(props.machine, relPath, size)
      if (shown === index.value) text.value = content
    } else if (kind === 'image' || kind === 'pdf') {
      const object = await blobUrl(props.machine, relPath, name, size)
      if (shown !== index.value) return URL.revokeObjectURL(object)
      stop = () => URL.revokeObjectURL(object)
      url.value = object
    } else {
      const media = await mediaUrl(props.machine, relPath, name, size)
      if (shown !== index.value) return media.close()
      stop = media.close
      url.value = media.url
    }
  } catch (err) {
    if (shown !== index.value) return
    error.value = messageFor(err)
    await props.machine.failed()
  }
}

async function download() {
  saving.value = true
  error.value = ''
  try {
    const { relPath, name } = file.value
    const size = await sizeNow(relPath)
    await save(name, size, await (await props.machine.get()).read(relPath, 0, size), () => {})
  } catch (err) {
    error.value = messageFor(err)
    await props.machine.failed()
  } finally {
    saving.value = false
  }
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close')
  else if (event.key === 'ArrowLeft' && prev.value !== null) index.value = prev.value
  else if (event.key === 'ArrowRight' && next.value !== null) index.value = next.value
}

watch(index, load)
onMounted(() => {
  void load()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  release()
})
</script>

<template>
  <div class="preview" role="dialog" aria-modal="true" :aria-label="file.name">
    <header>
      <span class="what">{{ file.name }} <span class="muted small">{{ formatSize(file.size) }}</span></span>
      <button type="button" :disabled="saving" @click="download">{{ saving ? 'Saving…' : 'Download' }}</button>
      <button type="button" aria-label="Close" @click="emit('close')">✕</button>
    </header>

    <div class="stage">
      <button v-if="prev !== null" type="button" class="step" aria-label="Previous image" @click="index = prev">‹</button>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <pre v-else-if="text !== null" class="text">{{ text }}</pre>
      <p v-else-if="!url" class="muted">Loading from the sender’s computer…</p>
      <img v-else-if="type === 'image'" :src="url" :alt="file.name" />
      <iframe v-else-if="type === 'pdf'" :src="url" :title="file.name" />
      <video v-else-if="type === 'video'" :src="url" controls autoplay playsinline />
      <audio v-else :src="url" controls autoplay />
      <button v-if="next !== null" type="button" class="step" aria-label="Next image" @click="index = next">›</button>
    </div>
  </div>
</template>
