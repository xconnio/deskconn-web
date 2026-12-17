<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

import { terminalCssVars } from '@/utils/terminalSettings'

// A menu of the terminal's, opened at a point and kept inside the page.
export interface TerminalMenuItem {
  label: string
  keys?: string
  disabled?: boolean
  run: () => void
}

const props = defineProps<{
  x: number
  y: number
  /** null is a line between items. */
  items: (TerminalMenuItem | null)[]
  /** Side by side, over a touch selection. */
  row?: boolean
}>()
const emit = defineEmits<{ close: [picked?: boolean] }>()

const MARGIN = 8
const menu = ref<HTMLDivElement | null>(null)
const left = ref(props.x)
const top = ref(props.y)

// Esc only closes it; another key closes it and goes where it was going.
function onKeydown(e: KeyboardEvent) {
  if (menu.value?.contains(e.target as Node) && e.key !== 'Escape') return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
  }
  emit('close')
}

onMounted(() => {
  const { offsetWidth, offsetHeight } = menu.value!
  left.value = Math.max(MARGIN, Math.min(props.x, window.innerWidth - offsetWidth - MARGIN))
  top.value = Math.max(MARGIN, Math.min(props.y, window.innerHeight - offsetHeight - MARGIN))
  window.addEventListener('keydown', onKeydown, true)
})
onUnmounted(() => window.removeEventListener('keydown', onKeydown, true))

function run(item: TerminalMenuItem) {
  emit('close', true)
  item.run()
}
</script>

<template>
  <Teleport to="body">
    <div class="term-menu-backdrop" @pointerdown="emit('close')" @contextmenu.prevent="emit('close')"></div>
    <div
      ref="menu"
      class="term-menu"
      :class="{ 'term-menu--row': row }"
      :style="{ ...terminalCssVars, left: `${left}px`, top: `${top}px` }"
      role="menu"
      @mousedown.prevent
      @contextmenu.prevent
    >
      <template v-for="(item, i) in items" :key="i">
        <button v-if="item" class="term-menu-item" role="menuitem" :disabled="item.disabled" @click="run(item)">
          <span>{{ item.label }}</span>
          <span v-if="item.keys" class="term-menu-keys">{{ item.keys }}</span>
        </button>
        <div v-else class="term-menu-line" role="separator"></div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.term-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9998;
}

.term-menu {
  position: fixed;
  z-index: 9999;
  min-width: 200px;
  padding: 4px;
  border: 1px solid var(--term-border);
  border-radius: 8px;
  background: var(--term-popup);
  box-shadow: 0 10px 15px rgba(0, 0, 0, 0.3);
}

.term-menu-item {
  display: flex;
  justify-content: space-between;
  gap: 24px;
  width: 100%;
  padding: 6px 12px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--term-fg);
  font-family: inherit;
  font-size: 14px;
  white-space: nowrap;
  cursor: default;
}

.term-menu-item:hover:not(:disabled),
.term-menu-item:focus-visible {
  background: var(--term-hover);
  outline: none;
}

.term-menu-keys {
  color: var(--term-muted);
}

.term-menu-item:disabled {
  color: var(--term-muted);
  opacity: 0.6;
}

.term-menu-line {
  height: 1px;
  margin: 4px 0;
  background: var(--term-border);
}

.term-menu--row {
  display: flex;
  min-width: 0;
}

.term-menu--row .term-menu-item {
  padding: 10px 14px;
}
</style>
