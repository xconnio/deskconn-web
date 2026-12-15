<script setup lang="ts">
defineProps<{
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
}>()

const emit = defineEmits<{ confirm: []; cancel: [] }>()
</script>

<template>
  <div v-if="open" class="fs-overlay dialog-overlay" @click.self="emit('cancel')">
    <div class="action-dialog">
      <h4 class="dialog-title">{{ title }}</h4>
      <p class="dialog-body">{{ message }}</p>
      <div class="dialog-actions">
        <button class="dialog-btn" @click="emit('cancel')">{{ cancelLabel ?? 'Cancel' }}</button>
        <button class="dialog-btn dialog-btn-danger" @click="emit('confirm')">
          {{ confirmLabel ?? 'Confirm' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Absolute, not fixed — scopes the overlay to the nearest positioned
   ancestor, which is the FloatingWindow it's rendered inside (always
   position: absolute/fixed itself), instead of covering the whole page. */
.fs-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  z-index: 2000;
  display: flex;
  justify-content: center;
  backdrop-filter: blur(2px);
}

.dialog-overlay {
  align-items: center;
  padding: 1.25rem;
}
</style>
