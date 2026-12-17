<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Terminal } from '@xterm/xterm'
import type { SearchAddon } from '@xterm/addon-search'

import { terminalAction } from '@/utils/terminalKeys'
import { terminalTheme } from '@/utils/terminalSettings'

// Find in a terminal's screen and scrollback: Enter searches, from the newest match, then goes to
// older ones, and Shift+Enter to newer.
const props = defineProps<{ term: Terminal; search: SearchAddon }>()
const emit = defineEmits<{ close: [] }>()

const input = ref<HTMLInputElement | null>(null)
const query = ref('')
const submitted = ref(false)
const results = ref({ resultIndex: -1, resultCount: 0 })

const status = computed(() => {
  if (!query.value) return ''
  if (!submitted.value) return 'Press Enter'
  const { resultIndex, resultCount } = results.value
  if (!resultCount) return 'No matches'
  // The addon counts from the oldest, and not at all past its limit.
  return resultIndex < 0 ? `${resultCount}+ matches` : `${resultCount - resultIndex} of ${resultCount}`
})

function navigate(older: boolean) {
  if (!submitted.value) return
  const { match, matchActive } = terminalTheme.value
  const options = {
    decorations: {
      matchBackground: match,
      activeMatchBackground: matchActive,
      matchOverviewRuler: match,
      activeMatchColorOverviewRuler: matchActive,
    },
  }
  if (older) props.search.findPrevious(query.value, options)
  else props.search.findNext(query.value, options)
}

function submit(older: boolean) {
  if (!query.value) return
  const first = !submitted.value
  submitted.value = true
  navigate(first || older)
}

function clear() {
  props.search.clearDecorations()
  props.term.clearSelection()
}

watch(query, () => {
  if (!submitted.value) return
  submitted.value = false
  clear()
})

function onKeydown(e: KeyboardEvent) {
  if (e.isComposing) return
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'Enter') submit(!e.shiftKey)
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') navigate(e.key === 'ArrowUp')
  else if (terminalAction(e) === 'find') focus()
  else return
  e.preventDefault()
  e.stopPropagation()
}

function focus() {
  input.value?.focus()
  input.value?.select()
}
defineExpose({ focus })

const listener = props.search.onDidChangeResults((r) => (results.value = r))
onMounted(focus)
onUnmounted(() => {
  listener.dispose()
  clear()
})
</script>

<template>
  <div class="term-find" role="search" @keydown="onKeydown">
    <input ref="input" v-model="query" placeholder="Find in terminal…" aria-label="Find in terminal" spellcheck="false" autocapitalize="off" autocomplete="off" />
    <span role="status">{{ status }}</span>
    <button title="Older match" aria-label="Older match" @click="navigate(true)">↑</button>
    <button title="Newer match" aria-label="Newer match" @click="navigate(false)">↓</button>
    <button title="Close search" aria-label="Close search" class="term-find-close" @click="emit('close')">×</button>
  </div>
</template>

<style scoped>
.term-find {
  display: flex;
  align-items: center;
  flex: none;
  gap: 8px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--term-border);
  background: var(--term-bg);
  color: var(--term-fg);
  font-size: 14px;
}

input {
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--term-border);
  border-radius: 6px;
  outline: none;
  background: transparent;
  color: inherit;
}

input:focus {
  border-color: var(--term-muted);
}

input::placeholder {
  color: var(--term-muted);
}

span {
  white-space: nowrap;
}

button {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: inherit;
  font-size: 16px;
  line-height: 1;
}

.term-find-close {
  font-size: 20px;
}

button:hover {
  background: var(--term-hover);
}
</style>
