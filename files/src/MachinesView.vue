<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'

import OverviewGrid from '@/components/OverviewGrid.vue'
import { useMachinesStore } from '@/stores/machines'
import { useSettingsStore } from '@/stores/settings'

const router = useRouter()
const machinesStore = useMachinesStore()
const settingsStore = useSettingsStore()

// OverviewGrid keys cards by id: the realm, as every page here does.
const machines = computed(() => machinesStore.desktops.map((d) => ({ ...d, id: d.realm })))

function open(machine: { realm: string; name: string }) {
  router.push({ name: 'desktop-launcher', params: { realm: machine.realm }, query: { name: machine.name } })
}
</script>

<template>
  <div v-if="!machinesStore.hasLoadedDesktops" class="machines-loading">
    <div class="spinner-border" role="status">
      <span class="visually-hidden">Loading...</span>
    </div>
  </div>

  <OverviewGrid v-else title="Machines" :entries="machines" empty-message="No machines found" @select="open">
    <template #preview="{ entry }">
      <div class="machine-card-image" :style="{ backgroundImage: settingsStore.getWallpaperGradientCss(entry.realm) }">
        <i class="bi bi-folder2-open"></i>
      </div>
    </template>
    <template #label="{ entry }">
      <div class="overview-label">
        <span aria-hidden="true">{{ entry.icon }}</span>
        {{ entry.name }}
      </div>
    </template>
  </OverviewGrid>
</template>

<style scoped>
.machines-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #0f172a;
}

.machines-loading .spinner-border {
  color: rgba(255, 255, 255, 0.85);
}

.machine-card-image {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 2.5rem;
  color: rgba(255, 255, 255, 0.85);
}
</style>
