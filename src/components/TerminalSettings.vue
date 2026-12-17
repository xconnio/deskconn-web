<script setup lang="ts">
import { onMounted, ref } from 'vue'

import {
  clampFontSize, FONT_SIZES, MAX_SCROLLBACK, TERMINAL_THEMES, terminalSettings as settings,
} from '@/utils/terminalSettings'

// The terminal's settings, over it. A change applies straight away, to every terminal open.
const emit = defineEmits<{ close: [] }>()

const dialog = ref<HTMLDivElement | null>(null)
onMounted(() => dialog.value?.focus())

function setScrollback(e: Event) {
  const field = e.target as HTMLInputElement
  const lines = Math.trunc(field.valueAsNumber)
  if (lines >= 0) settings.scrollback = Math.min(lines, MAX_SCROLLBACK)
  // What was taken, or what there was.
  field.value = String(settings.scrollback)
}
</script>

<template>
  <div class="term-settings-backdrop" @click.self="emit('close')">
    <div
      ref="dialog"
      class="term-settings"
      role="dialog"
      aria-label="Terminal settings"
      tabindex="-1"
      @keydown.esc.prevent.stop="emit('close')"
    >
      <header>
        Settings
        <button class="icon-btn" title="Close" aria-label="Close" @click="emit('close')"><i class="bi bi-x-lg"></i></button>
      </header>
      <div class="setting">
        <div>Theme<small>The colors of the terminals</small></div>
        <div class="themes" role="group" aria-label="Theme">
          <button
            v-for="(theme, name) in TERMINAL_THEMES"
            :key="name"
            :aria-pressed="settings.theme === name"
            @click="settings.theme = name"
          >{{ theme.label }}</button>
        </div>
      </div>
      <div class="setting">
        <div>Font Size<small>The terminals' text, in pixels</small></div>
        <div class="font-size">
          <button class="icon-btn" title="Smaller" aria-label="Smaller" :disabled="settings.fontSize <= FONT_SIZES.min" @click="settings.fontSize = clampFontSize(settings.fontSize - 1)"><i class="bi bi-dash-lg"></i></button>
          <output>{{ settings.fontSize }}</output>
          <button class="icon-btn" title="Larger" aria-label="Larger" :disabled="settings.fontSize >= FONT_SIZES.max" @click="settings.fontSize = clampFontSize(settings.fontSize + 1)"><i class="bi bi-plus-lg"></i></button>
        </div>
      </div>
      <label class="setting">
        <div>Scrollback<small>The history each terminal keeps</small></div>
        <div class="scrollback">
          <input type="number" min="0" :max="MAX_SCROLLBACK" :value="settings.scrollback" @change="setScrollback" />
          lines
        </div>
      </label>
    </div>
  </div>
</template>

<style scoped>
.term-settings-backdrop {
  position: absolute;
  inset: 0;
  z-index: 200;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 48px 16px 16px;
  overflow: auto;
}

.term-settings {
  width: 480px;
  max-width: 100%;
  border: 1px solid var(--term-border);
  border-radius: 8px;
  outline: none;
  background: var(--term-popup);
  box-shadow: 0 10px 15px rgba(0, 0, 0, 0.3);
  color: var(--term-fg);
  font-size: 14px;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 8px 8px 16px;
  border-bottom: 1px solid var(--term-border);
  font-size: 16px;
}

.setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 12px 16px;
}

small {
  display: block;
  color: var(--term-muted);
  font-size: 12px;
}

button {
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--term-muted);
}

button:hover:not(:disabled) {
  background: var(--term-hover);
  color: var(--term-fg);
}

button:disabled {
  opacity: 0.4;
}

.icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
}

.themes {
  display: flex;
  gap: 4px;
  padding: 2px;
  border: 1px solid var(--term-border);
  border-radius: 8px;
}

.themes button {
  padding: 4px 12px;
}

.themes button[aria-pressed='true'] {
  background: var(--term-active);
  color: var(--term-fg);
}

.font-size,
.scrollback {
  display: flex;
  align-items: center;
  gap: 4px;
}

output {
  width: 40px;
  text-align: center;
}

.scrollback {
  gap: 8px;
  color: var(--term-muted);
}

.scrollback input {
  width: 96px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--term-border);
  border-radius: 6px;
  outline: none;
  background: var(--term-bg);
  color: var(--term-fg);
  text-align: right;
  appearance: textfield;
}

.scrollback input::-webkit-inner-spin-button {
  appearance: none;
}

.scrollback input:focus {
  border-color: var(--term-muted);
}
</style>
