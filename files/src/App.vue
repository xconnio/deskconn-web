<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'

import { filesOnlyKey } from '@/composables/filesOnly'
import { useAccountSession } from '@/composables/useAccountSession'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

const router = useRouter()
const route = useRoute()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

useAccountSession(router)
// This site's key may only work with files (user:files): no sharing, no account settings.
provide(filesOnlyKey, true)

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

// The machine whose files are open, by name once the list has it.
const machineName = computed(() => {
  if (route.name !== 'desktop-launcher') return null
  const realm = route.params.realm as string
  return machinesStore.desktops.find((d) => d.realm === realm)?.name ?? (route.query.name as string) ?? realm
})
</script>

<template>
  <div class="files-app">
    <header v-if="authStore.isAuthenticated" class="files-bar">
      <RouterLink to="/" class="files-brand">Deskconn <span>Files</span></RouterLink>
      <template v-if="machineName">
        <i class="bi bi-chevron-right files-sep" aria-hidden="true"></i>
        <RouterLink to="/" class="files-machine" title="Machines">{{ machineName }}</RouterLink>
      </template>
      <span class="files-user" :title="authStore.user?.email">{{ authStore.user?.email }}</span>
      <button class="files-signout" :disabled="signingOut" @click="signOut">Sign out</button>
    </header>
    <main class="files-main">
      <RouterView :key="route.path" />
    </main>
  </div>
</template>

<style>
body {
  background: #ffffff;
}

.files-app {
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
}

.files-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* The file page fills what's under the bar, not the whole window. */
.files-main .file-explorer-page {
  min-height: 0;
  flex: 1;
}
</style>

<style scoped>
.files-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid #e5e7eb;
  background: #fff;
}

.files-brand {
  font-weight: 700;
  color: #0f172a;
  text-decoration: none;
}

.files-brand span {
  color: #2563eb;
}

.files-sep {
  color: #94a3b8;
  font-size: 0.75rem;
}

.files-machine {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #334155;
  text-decoration: none;
}

.files-machine:hover {
  text-decoration: underline;
}

.files-user {
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #64748b;
  font-size: 0.875rem;
}

.files-signout {
  flex-shrink: 0;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #fff;
  color: #334155;
  font-size: 0.875rem;
  padding: 0.2rem 0.65rem;
  cursor: pointer;
}

.files-signout:hover {
  background: #f1f5f9;
}
</style>
