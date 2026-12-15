import { ref } from 'vue'
import { defineStore } from 'pinia'

import { useSessionCacheStore } from '@/stores/sessionCache'
import { formatDesktopError } from '@/utils/desktopError'
import { encryptedCall } from '@/utils/encryptedCall'

const PROCEDURE_LIST = 'com.deskconn.capabilities.list'
const PROCEDURE_SET = 'com.deskconn.admin.capabilities.set'

/** One app the machine's owner/admin can turn on or off (deskconnd's capabilities.list). */
export interface Capability {
  id: string
  name: string
  enabled: boolean
  /** Apps this one can't work without: turning one off turns this off too. */
  requires: string[]
  /** The procedure to exchange keys with before calling the app's procedures. */
  key_exchange?: string
  /** A manifest app: its UI is YAML the client renders (see ManifestAppPanel). */
  manifest?: boolean
}

export const useCapabilitiesStore = defineStore('capabilities', () => {
  const sessionCacheStore = useSessionCacheStore()

  /** Per realm: missing until the machine answers, null if its deskconnd is too old to have
   * capabilities. */
  const byRealm = ref<Record<string, Capability[] | null>>({})

  async function fetch(realm: string) {
    const session = await sessionCacheStore.acquire(realm)
    if (!session) return
    try {
      byRealm.value[realm] =
        (await encryptedCall<Capability[]>(session, realm, PROCEDURE_LIST)) ?? []
    } catch {
      // Older deskconnd without capabilities: every app stays available.
      // One that has listed them before just failed this time: keep that list.
      byRealm.value[realm] ??= null
    }
  }

  /** Enables or disables an app; throws a readable message (e.g. not an owner/admin). */
  async function set(realm: string, id: string, enabled: boolean) {
    const session = await sessionCacheStore.acquire(realm)
    if (!session) throw new Error('Desktop is offline.')
    try {
      byRealm.value[realm] =
        (await encryptedCall<Capability[]>(session, realm, PROCEDURE_SET, { id, enabled })) ?? []
    } catch (err) {
      throw new Error(formatDesktopError(err))
    }
  }

  /** False only for an app the machine reports as disabled; unknown apps (Settings,
   * viewers) and older machines count as enabled. */
  function isEnabled(realm: string, id: string): boolean {
    return byRealm.value[realm]?.find((c) => c.id === id)?.enabled ?? true
  }

  /** For apps served outside deskconnd (media-app's Pictures, Videos, Documents): only
   * shown while the machine lists them as enabled, i.e. while their process runs. Older
   * machines, without capabilities, serve them themselves. Not before the machine has
   * answered, or they'd show for a moment on one without them. */
  function isListed(realm: string, id: string): boolean {
    const list = byRealm.value[realm]
    return list === null || (list?.find((c) => c.id === id)?.enabled ?? false)
  }

  /** The app's key exchange; undefined on older machines, which serve every app with
   * deskconnd's own. */
  function keyExchange(realm: string, id: string): string | undefined {
    return byRealm.value[realm]?.find((c) => c.id === id)?.key_exchange
  }

  return { byRealm, fetch, set, isEnabled, isListed, keyExchange }
})
