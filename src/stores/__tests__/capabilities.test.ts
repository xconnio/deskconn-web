import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const encryptedCall = vi.hoisted(() => vi.fn())
vi.mock('@/utils/encryptedCall', () => ({ encryptedCall }))
vi.mock('@/stores/sessionCache', () => ({ useSessionCacheStore: () => ({ acquire: async () => ({}) }) }))

import { useCapabilitiesStore } from '../capabilities'

beforeEach(() => setActivePinia(createPinia()))

it('lists an app only once the machine has answered', async () => {
  const store = useCapabilitiesStore()
  expect(store.isListed('m', 'pictures')).toBe(false)

  encryptedCall.mockResolvedValueOnce([{ id: 'pictures', name: 'Pictures', enabled: true, requires: [] }])
  await store.fetch('m')
  expect(store.isListed('m', 'pictures')).toBe(true)
  expect(store.isListed('m', 'videos')).toBe(false)

  // A later failure keeps the list.
  encryptedCall.mockRejectedValueOnce(new Error('lost'))
  await store.fetch('m')
  expect(store.isListed('m', 'videos')).toBe(false)
})

it('lists every app of a machine without capabilities', async () => {
  const store = useCapabilitiesStore()
  encryptedCall.mockRejectedValueOnce(new Error('no such procedure'))
  await store.fetch('old')
  expect(store.isListed('old', 'pictures')).toBe(true)
})
