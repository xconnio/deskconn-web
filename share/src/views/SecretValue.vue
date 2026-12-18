<script setup lang="ts">
import { computed, ref } from 'vue'

import { characterRuns } from '../lib/secret'

const props = defineProps<{ value: string; label?: string; visible?: boolean }>()

// Visible: not a secret one, shown with nothing to hide it.
const shown = ref(props.visible)
const copied = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

const name = computed(() => props.label ?? 'secret')
const runs = computed(() => (shown.value ? characterRuns(props.value) : []))

async function copy() {
  await navigator.clipboard.writeText(props.value)
  copied.value = true
  clearTimeout(timer)
  timer = setTimeout(() => (copied.value = false), 2000)
}
</script>

<template>
  <div class="value" :class="{ long: shown && value.length > 16 }">
    <div class="what">
      <span v-if="label" class="muted small">{{ label }}</span>
      <code v-if="shown"><span v-for="(run, i) in runs" :key="i" :class="run.kind">{{ run.text }}</span></code>
      <!-- As many dots whatever the value: its length isn't told. -->
      <span v-else class="dots" role="img" aria-label="Hidden">••••••••••</span>
    </div>
    <button v-if="!visible" type="button" class="link" :aria-label="`${shown ? 'Hide' : 'Show'} ${name}`" @click="shown = !shown">
      {{ shown ? 'Hide' : 'Show' }}
    </button>
    <button type="button" :aria-label="`${copied ? 'Copied' : 'Copy'} ${name}`" @click="copy">
      {{ copied ? 'Copied' : 'Copy' }}
    </button>
  </div>
</template>
