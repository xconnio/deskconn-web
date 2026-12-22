<script setup lang="ts" generic="T extends { id: number; label: string }">
import { ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

import TabStrip from '@/components/TabStrip.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

// A site's top bar: its tabs, a menu to open one on any machine, and signing out.
const props = defineProps<{
  name: string
  tabs: T[]
  /** Null on the machine list, which shows no tabs: they stay open, behind it. */
  activeId: number | null
  /** White, over a page that is; navy otherwise, as the machine list. */
  light?: boolean
  /** The terminal's tabs: see TabStrip. */
  terminal?: boolean
  /** Lets tabs be dragged out: see TabStrip. */
  draggableTabs?: boolean
  /** The menu's name, shown on its button. */
  menuLabel?: string
  /** Asked on Sign out, which goes on only if true. */
  beforeSignOut?: () => Promise<boolean>
}>()
const emit = defineEmits<{
  switch: [id: number]
  close: [id: number]
  /** A new tab: on realm, or the active tab's machine. */
  add: [realm?: string]
  move: [from: number, to: number]
  'tab-menu': [id: number, event: MouseEvent]
  'drag-start': [id: number]
}>()

const router = useRouter()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

const signingOut = ref(false)
async function signOut() {
  if (props.beforeSignOut && !(await props.beforeSignOut())) return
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
    <div v-if="activeId !== null" class="site-tabs-row">
      <TabStrip
        class="site-tabs"
        :tabs="tabs"
        :active-id="activeId"
        :terminal="terminal"
        :draggable-tabs="draggableTabs"
        new-tab-title="New tab on this machine"
        @switch="emit('switch', $event)"
        @close="(id) => emit('close', id)"
        @add="emit('add')"
        @move="(from, to) => emit('move', from, to)"
        @tab-menu="(id, e) => emit('tab-menu', id, e)"
        @drag-start="emit('drag-start', $event)"
      />
      <div class="dropdown">
        <button
          class="site-menu-btn"
          :title="menuLabel ?? 'New tab on…'"
          :aria-label="menuLabel ?? 'New tab on another machine'"
          data-bs-toggle="dropdown"
          data-bs-popper-config='{"strategy":"fixed"}'
          aria-expanded="false"
        >
          {{ menuLabel }} <i class="bi bi-chevron-down"></i>
        </button>
        <ul class="dropdown-menu">
          <slot name="machines">
            <li v-for="m in machinesStore.desktops" :key="m.realm">
              <button class="dropdown-item" @click="emit('add', m.realm)">
                <span aria-hidden="true">{{ m.icon }}</span> {{ m.name }}
              </button>
            </li>
          </slot>
          <slot name="menu" />
        </ul>
      </div>
    </div>
    <slot name="actions" />
    <span class="site-user" :title="authStore.user?.email">{{ authStore.user?.email }}</span>
    <button class="site-signout" :disabled="signingOut" @click="signOut">Sign out</button>
  </header>
</template>

<style scoped>
.site-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  /* As tall without tabs, on the machine list, as with them. */
  min-height: 49px;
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

.site-tabs:not(.tab-bar--terminal) :deep(.tab-item.tab-active) {
  background: rgba(255, 255, 255, 0.12);
}

/* No taller than the tabs, which would sit off-centre. */
.site-tabs :deep(.tab-add) {
  margin-block: 0;
}

/* Bootstrap's menu, looking as the apps' own (EmbeddedDesktopFiles' .entry-dropdown). */
.site-tabs-row .dropdown-menu {
  padding: 0.3rem;
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 12px;
  background: #fff;
  box-shadow:
    0 8px 28px rgba(0, 0, 0, 0.14),
    0 2px 8px rgba(0, 0, 0, 0.07);
  animation: site-menu-pop 0.13s var(--ease-out);
}

.site-tabs-row :deep(.dropdown-item) {
  padding: 0.55rem 0.7rem;
  border-radius: 8px;
  color: #21313f;
  font-size: 0.85rem;
  font-weight: 600;
  transition: background 0.12s;
}

.site-tabs-row :deep(.dropdown-item:hover),
.site-tabs-row :deep(.dropdown-item:focus),
.site-tabs-row :deep(.dropdown-item:active) {
  background: #f1f5f9;
  color: #21313f;
}

.site-tabs-row :deep(.dropdown-divider) {
  margin: 0.2rem 0.5rem;
  border-color: #e2e8f0;
  opacity: 1;
}

/* Not dropdown-pop: Popper places the menu with transform, which that would override. */
@keyframes site-menu-pop {
  from {
    opacity: 0;
    translate: 0 -4px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .site-tabs-row .dropdown-menu {
    animation-name: site-menu-fade;
  }
}

@keyframes site-menu-fade {
  from {
    opacity: 0;
  }
}

.site-menu-btn {
  white-space: nowrap;
  border: none;
  border-radius: 4px;
  background: none;
  color: #a9a9a9;
  font-size: 0.7rem;
  padding: 0.35rem 0.45rem;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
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
  transition: background 0.12s;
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
