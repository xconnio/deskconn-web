<script setup lang="ts">
import { computed } from 'vue'

import { iconClassForEntry, iconStyleForEntry } from '@/utils/entryIcons'

// What a share holds, as the Files app draws it; a secret has a lock.
const props = defineProps<{ type: 'file' | 'folder' | 'secret'; name: string }>()

const entry = computed(() => ({ name: props.name, is_dir: props.type === 'folder' }))
const style = computed(() =>
  props.type === 'secret' ? { color: '#b45309', background: '#fef3c7' } : iconStyleForEntry(entry.value),
)
</script>

<template>
  <span class="icon" :style="style" aria-hidden="true">
    <i class="bi" :class="type === 'secret' ? 'bi-lock-fill' : iconClassForEntry(entry)"></i>
  </span>
</template>
