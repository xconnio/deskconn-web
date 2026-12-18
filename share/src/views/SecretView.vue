<script setup lang="ts">
import { computed, ref } from 'vue'

import { secretLines } from '../lib/secret'
import SecretValue from './SecretValue.vue'

const props = defineProps<{ secret: string; visible: string[] }>()

const lines = computed(() => secretLines(props.secret))
// A comment may hold a secret too (an old password): with any value hidden, so are comments.
const allVisible = computed(() => !!lines.value?.every(({ key }) => key === null || props.visible.includes(key)))
const copied = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

async function copyAll() {
  await navigator.clipboard.writeText(props.secret)
  copied.value = true
  clearTimeout(timer)
  timer = setTimeout(() => (copied.value = false), 2000)
}
</script>

<template>
  <div class="secret">
    <template v-if="lines">
      <ul class="values">
        <li v-for="(line, i) in lines" :key="i">
          <p v-if="line.key === null && allVisible" class="muted small">{{ line.value }}</p>
          <SecretValue v-else :label="line.key ?? 'Comment'" :value="line.value" :visible="line.key !== null && visible.includes(line.key)" />
        </li>
      </ul>
      <button type="button" class="wide" @click="copyAll">{{ copied ? 'Copied' : 'Copy all' }}</button>
    </template>
    <div v-else class="values"><SecretValue :value="secret" /></div>
    <p class="muted small">This won’t be shown again once you leave the page.</p>
  </div>
</template>
