<script setup lang="ts">
import { computed, defineAsyncComponent, provide } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'

import { filesOnlyKey } from '@/composables/filesOnly'
import { useAccountSession } from '@/composables/useAccountSession'
import { useMachineTabs } from '@/site/machineTabs'
import SiteBar from '@/site/SiteBar.vue'
import { useAuthStore } from '@/stores/auth'
import { useMachinesStore } from '@/stores/machines'

const DesktopFilesView = defineAsyncComponent(() => import('@/views/DesktopFilesView.vue'))

const route = useRoute()
const authStore = useAuthStore()
const machinesStore = useMachinesStore()

useAccountSession(useRouter())
// This site's key may only work with files (user:files): no sharing, no account settings.
provide(filesOnlyKey, true)

// path: the folder it's in. A link may name the one to open its machine's tab in.
const { tabs, activeId, openRealm, activeTab, isShown, showTab, openTab, closeTab } = useMachineTabs<{
  path: string
  initialPath?: string
}>(() => ({ path: '', initialPath: typeof route.query.path === 'string' ? route.query.path : undefined }))

const stripTabs = computed(() =>
  tabs.value.map((t) => {
    const name = machinesStore.desktops.find((d) => d.realm === t.realm)?.name ?? 'Machine'
    const folder = t.path.split('/').filter(Boolean).pop()
    return { id: t.id, label: folder ? `${name} · ${folder}` : name }
  }),
)

function addTab(realm = activeTab.value?.realm) {
  if (realm) showTab(openTab(realm, { initialPath: undefined }))
}
</script>

<template>
  <div class="site-app">
    <SiteBar
      v-if="authStore.isAuthenticated"
      name="Files"
      :tabs="stripTabs"
      :active-id="openRealm ? activeId : null"
      :light="!!openRealm"
      @switch="(id) => showTab(tabs.find((t) => t.id === id)!)"
      @close="closeTab"
      @add="addTab"
    />
    <main class="site-main">
      <RouterView :key="route.path" />
      <div v-for="tab in tabs" v-show="isShown(tab)" :key="tab.id" class="files-tab">
        <DesktopFilesView
          :realm="tab.realm"
          :initial-path="tab.initialPath"
          :focused="isShown(tab)"
          @path="tab.path = $event"
        />
      </div>
    </main>
  </div>
</template>

<style>
@import '@/site/site.css';

body {
  background: #ffffff;
}

.files-tab {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* The file page and its preview fill what's under the bar, not the whole window, so the tabs
   stay in reach. .site-app too: the view's own scoped styles load later, and win a tie. */
.site-app .site-main .file-explorer-page {
  min-height: 0;
  flex: 1;
}

.site-app .site-main .file-preview-overlay {
  position: absolute;
}
</style>
