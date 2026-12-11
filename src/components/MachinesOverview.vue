<script setup lang="ts">
import { computed, ref, type ComponentPublicInstance } from 'vue'
import { useMachinesStore } from '@/stores/machines'
import { useSettingsStore } from '@/stores/settings'
import { useDesktopSessionsStore } from '@/stores/desktopSessions'
import { useMachinesOverviewStore } from '@/stores/machinesOverview'
import { useAuthStore } from '@/stores/auth'
import { useSessionCacheStore } from '@/stores/sessionCache'
import { authService } from '@/services/authService'
import { openLauncher } from '@/router/navigation'
import { machinesOverviewReturnRealm } from '@/router/index'
import OverviewGrid from '@/components/OverviewGrid.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'

interface DesktopCard { id: string; realm: string; name: string; icon: string; authid?: string; role?: string }

const machinesStore = useMachinesStore()
const settingsStore = useSettingsStore()
const desktopSessionsStore = useDesktopSessionsStore()
const machinesOverviewStore = useMachinesOverviewStore()
const authStore = useAuthStore()
const sessionCacheStore = useSessionCacheStore()

// A realm can have a live DesktopSessionHost mounted (e.g. it's the one
// currently open) before machinesStore has finished loading the machine
// list, or after it's since dropped out of that list — every live realm
// still gets a card, falling back to the raw realm as the name.
//
// `id` here is always the realm, not the backend Desktop.id (a separate,
// unrelated value) — OverviewGrid's selection/highlight keys off `id`, and
// every navigation in this file (machinesOverviewReturnRealm, selectMachine)
// keys off realm, so the two must be the same value or the active card never matches.
const displayDesktops = computed<DesktopCard[]>(() => {
  const known = machinesStore.desktops
  const extra = desktopSessionsStore.knownRealms
    .filter((realm) => !known.some((d) => d.realm === realm))
    .map((realm) => ({ id: realm, realm, name: realm, icon: '🖥️' }))
  return [...known.map((d) => ({ ...d, id: d.realm })), ...extra]
})

// Registers this card's slot for DesktopSessionHost to teleport its live desktop into.
function setPreviewTarget(realm: string, el: Element | null) {
  if (el) machinesOverviewStore.registerPreviewTarget(realm, el as HTMLElement)
  else machinesOverviewStore.unregisterPreviewTarget(realm)
}

// Cached per realm — Vue calls a template ref function on every render of
// the owner regardless of the callback's identity, so this doesn't avoid
// that; it just avoids allocating a new function each render.
type TemplateRefCallback = (el: Element | ComponentPublicInstance | null) => void
const previewRefCallbacks = new Map<string, TemplateRefCallback>()
function previewRef(realm: string): TemplateRefCallback {
  let fn = previewRefCallbacks.get(realm)
  if (!fn) {
    fn = (el) => setPreviewTarget(realm, el as Element | null)
    previewRefCallbacks.set(realm, fn)
  }
  return fn
}

function selectMachine(desktop: DesktopCard) {
  openLauncher(desktop.realm)
}

// Owners only; standalone machines carry no authid, so they can't be detached.
const canDetach = (desktop: DesktopCard) => desktop.role === 'owner' && !!desktop.authid

// The machine waiting on the user to confirm detaching it; failed: the last try failed.
const pendingDetach = ref<{ desktop: DesktopCard; failed: boolean } | null>(null)

async function detachMachine(desktop: DesktopCard) {
  pendingDetach.value = null
  if (!authStore.session || !desktop.authid) return
  try {
    await authService.detachDesktop(authStore.session, desktop.authid)
  } catch (err) {
    console.error('Failed to detach machine', err)
    pendingDetach.value = { desktop, failed: true }
    return
  }
  if (machinesOverviewReturnRealm.value === desktop.realm) machinesOverviewReturnRealm.value = null
  desktopSessionsStore.forget(desktop.realm)
  // The router drops the realm but not sessions already in it: leave ours.
  sessionCacheStore.invalidate(desktop.realm)
  // Not a refetch: fetchMachines skips while another fetch is running.
  machinesStore.desktops = machinesStore.desktops.filter((d) => d.realm !== desktop.realm)
}

// Only shown when this overview was reached from a desktop (e.g. the dock's
// Machines button) — nothing to close back to when it's the initial landing page.
function closeOverview() {
  if (machinesOverviewReturnRealm.value) openLauncher(machinesOverviewReturnRealm.value)
}
</script>

<template>
  <div v-if="!machinesStore.hasLoadedDesktops" class="machines-loading">
    <div class="spinner-border" role="status">
      <span class="visually-hidden">Loading...</span>
    </div>
  </div>

  <OverviewGrid
    v-else
    title="Machines"
    :entries="displayDesktops"
    :active-id="machinesOverviewReturnRealm"
    :show-back="!!machinesOverviewReturnRealm"
    empty-message="No machines found"
    :closable="canDetach"
    close-title="Detach machine"
    close-icon="bi-pc-display"
    @select="selectMachine"
    @close="pendingDetach = { desktop: $event, failed: false }"
    @back="closeOverview"
  >
    <template #preview="{ entry }">
      <div class="machines-card-image" :style="{ backgroundImage: settingsStore.getWallpaperGradientCss(entry.realm) }"></div>

      <div class="preview-live" :ref="previewRef(entry.realm)"></div>

      <!-- Blocks clicks/drags into the live-teleported desktop so the card still just selects the machine. -->
      <div class="preview-shield"></div>
    </template>

    <template #label="{ entry }">
      <div class="overview-label">
        <span aria-hidden="true">{{ entry.icon }}</span>
        {{ entry.name }}
      </div>
    </template>
  </OverviewGrid>

  <div v-if="pendingDetach" class="confirm-host">
    <ConfirmDialog
      open
      :title="pendingDetach.failed ? `Couldn't detach ${pendingDetach.desktop.name}` : `Detach ${pendingDetach.desktop.name}?`"
      :message="pendingDetach.failed
        ? 'Something went wrong. Try again.'
        : 'It\'s removed from your account, and everyone you\'ve shared it with loses access.'"
      :confirm-label="pendingDetach.failed ? 'Try again' : 'Detach'"
      @confirm="detachMachine(pendingDetach.desktop)"
      @cancel="pendingDetach = null"
    />
  </div>
</template>

<style scoped>
/* ConfirmDialog's overlay fills its nearest positioned ancestor — this makes
   that the whole viewport. */
.confirm-host {
  position: fixed;
  inset: 0;
  z-index: 2000;
}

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

.machines-card-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.preview-live {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.preview-shield {
  position: absolute;
  inset: 0;
}
</style>
