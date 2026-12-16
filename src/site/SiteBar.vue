<script setup lang="ts" generic="T extends { id: number; label: string }">
import { ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

import TabStrip from '@/components/TabStrip.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

// A site's top bar: its tabs, a menu to open one on any machine, and signing out.
defineProps<{
  name: string
  tabs: T[]
  activeId: number | null
  /** White, over a page that is; navy otherwise, as the machine list. */
  light?: boolean
}>()
const emit = defineEmits<{
  switch: [id: number]
  close: [id: number]
  /** A new tab: on realm, or the active tab's machine. */
  add: [realm?: string]
}>()

const router = useRouter()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

const signingOut = ref(false)
async function signOut() {
  signingOut.value = true
  try {
    await authStore.logout()
  } finally {
    signingOut.value = false
    router.push('/login')
  }
}
</script>

<template>
  <header class="site-bar" :class="{ 'site-bar--light': light }">
    <RouterLink to="/" class="site-brand">Deskconn <span>{{ name }}</span></RouterLink>
    <div v-if="tabs.length" class="site-tabs-row">
      <TabStrip
        class="site-tabs"
        :tabs="tabs"
        :active-id="activeId"
        new-tab-title="New tab on this machine"
        @switch="emit('switch', $event)"
        @close="(id) => emit('close', id)"
        @add="emit('add')"
      />
      <div class="dropdown">
        <button
          class="site-menu-btn"
          title="New tab on…"
          aria-label="New tab on another machine"
          data-bs-toggle="dropdown"
          data-bs-popper-config='{"strategy":"fixed"}'
          aria-expanded="false"
        >
          <i class="bi bi-chevron-down"></i>
        </button>
        <ul class="dropdown-menu">
          <li v-for="m in machinesStore.desktops" :key="m.realm">
            <button class="dropdown-item" @click="emit('add', m.realm)">
              <span aria-hidden="true">{{ m.icon }}</span> {{ m.name }}
            </button>
          </li>
          <slot name="menu" />
        </ul>
      </div>
    </div>
    <span class="site-user" :title="authStore.user?.email">{{ authStore.user?.email }}</span>
    <button class="site-signout" :disabled="signingOut" @click="signOut">Sign out</button>
  </header>
</template>

<style scoped>
.site-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  /* Same navy as OverviewGrid, so the bar and the Machines page read as one. */
  background: #0f172a;
}

.site-brand {
  flex-shrink: 0;
  font-weight: 700;
  color: #fff;
  text-decoration: none;
}

.site-brand:hover {
  color: #fff;
}

.site-brand span {
  color: var(--theme-accent-light);
}

.site-tabs-row {
  display: flex;
  align-items: center;
  min-width: 0;
}

.site-tabs {
  flex: 0 1 auto;
}

.site-tabs :deep(.tabs-list) {
  flex: 0 1 auto;
}

.site-tabs :deep(.tab-item.tab-active) {
  background: rgba(255, 255, 255, 0.12);
}

.site-menu-btn {
  border: none;
  border-radius: 4px;
  background: none;
  color: #a9a9a9;
  font-size: 0.7rem;
  padding: 0.35rem 0.45rem;
  cursor: pointer;
}

.site-menu-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #e2e8f0;
}

.site-user {
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #94a3b8;
  font-size: 0.875rem;
}

.site-signout {
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 6px;
  background: transparent;
  color: #e2e8f0;
  font-size: 0.875rem;
  padding: 0.2rem 0.65rem;
  cursor: pointer;
}

.site-signout:hover {
  background: rgba(255, 255, 255, 0.1);
}

/* TabStrip is drawn for a dark bar. */
.site-bar--light {
  border-bottom-color: #e5e7eb;
  background: #fff;
}

.site-bar--light .site-brand {
  color: #0f172a;
}

.site-bar--light .site-brand span {
  color: var(--theme-accent);
}

.site-bar--light .site-tabs :deep(.tab-item),
.site-bar--light .site-tabs :deep(.tab-scroll-btn),
.site-bar--light .site-tabs :deep(.tab-add) {
  color: #475569;
  border-color: #e5e7eb;
}

.site-bar--light .site-tabs :deep(.tab-item:hover),
.site-bar--light .site-tabs :deep(.tab-scroll-btn:hover:not(:disabled)),
.site-bar--light .site-tabs :deep(.tab-add:hover) {
  background: #f1f5f9;
  color: #0f172a;
}

.site-bar--light .site-tabs :deep(.tab-item.tab-active) {
  background: #e2e8f0;
  color: #0f172a;
  box-shadow: inset 0 -2px 0 var(--theme-accent);
}

.site-bar--light .site-menu-btn {
  color: #475569;
}

.site-bar--light .site-user {
  color: #64748b;
}

.site-bar--light .site-signout {
  border-color: #cbd5e1;
  color: #334155;
}

.site-bar--light .site-menu-btn:hover,
.site-bar--light .site-signout:hover {
  background: #f1f5f9;
}

/* Phones: the tabs get a row of their own. */
@media (max-width: 767px) {
  .site-bar {
    flex-wrap: wrap;
  }

  .site-tabs-row {
    order: 1;
    width: 100%;
  }

  .site-tabs,
  .site-tabs :deep(.tabs-list) {
    flex-grow: 1;
  }

  .site-user {
    display: none;
  }

  .site-signout {
    margin-left: auto;
  }
}
</style>
