import { ApplicationError } from '@xconnio/xconn'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/xconn', () => ({ ApplicationError }))

// The machine's encrypted share.add: what it was sent, and its answer.
const machine = vi.hoisted(() => ({ added: [] as Record<string, unknown>[], removed: [] as unknown[][] }))
vi.mock('@/utils/encryptedCall', () => ({
  encryptedCall: async (_session: unknown, realm: string, procedure: string, arg: Record<string, unknown>) => {
    expect([realm, procedure]).toEqual(['realm-1', 'com.deskconn.admin.share.add'])
    machine.added.push(arg)
    return { content_type: 'folder', name: 'photos', size: 42 }
  },
}))

const { createShare, listShares, newShareId, publicLinkKeys, revokeShare } = await import('../shares')

const machineSession = {
  call: async (procedure: string, args: unknown[]) => {
    machine.removed.push([procedure, ...args])
    return { args: [] }
  },
}

function cloud(answer: (procedure: string, args: unknown[], kwargs: Record<string, unknown>) => unknown[], connected = true) {
  const calls: { procedure: string; args: unknown[]; kwargs: Record<string, unknown> }[] = []
  return {
    calls,
    session: {
      native: { isConnected: () => connected },
      call: async (procedure: string, args: unknown[] = [], kwargs: Record<string, unknown> = {}) => {
        calls.push({ procedure, args, kwargs })
        return { args: answer(procedure, args, kwargs) }
      },
    },
  }
}

const fromBase64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const options = { recipients: [] as string[], expiresInDays: 7, maxDownloads: null as number | null }

beforeEach(() => {
  machine.added = []
  machine.removed = []
})

describe('createShare', () => {
  it('matches the spec vectors for a public link', async () => {
    const keys = await publicLinkKeys(
      Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i),
      Uint8Array.from({ length: 32 }, (_, i) => i),
    )
    expect(keys.token).toBe('oKGio6SlpqeoqaqrrK2urwABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f')
    expect(keys.authTokenHash).toBe('f015fdcfef4983f51ab7b23e460a78e5966854cb60a73ac5929794fe75f766e9')
    expect(Buffer.from(keys.contentKey).toString('hex')).toBe('eb884a7bcf4110ef71d3d22189938cc71cdc037184af105b2cb1fdf4c100e9c1')
  })

  it('makes a public link: the machine gets the content key, the share service only the hash', async () => {
    const service = cloud(() => [{ share_url: 'https://share.example/' }])
    const link = await createShare(service.session as never, machineSession as never, 'realm-1', 'machine-1', '/home/u/photos', options)

    // On the share site the share service names; the token is the share's ID and the secret
    // both sides' keys come from.
    expect(link.startsWith('https://share.example/#')).toBe(true)
    const token = fromBase64url(link.split('#')[1]!)
    expect(token).toHaveLength(48)
    const keys = await publicLinkKeys(token.slice(0, 16), token.slice(16))
    const add = machine.added[0]!
    expect(add).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      path: '/home/u/photos',
      auth_token_hash: keys.authTokenHash,
      content_key: Buffer.from(keys.contentKey).toString('base64'), // as Go reads []byte
      not_after: service.calls[0]!.kwargs.not_after,
    })

    const create = service.calls[0]!
    expect(create.procedure).toBe('com.deskconn.share.create')
    expect(create.args).toEqual([add.id, 'machine-1', 'folder', 'photos'])
    expect(create.kwargs).toEqual({ not_after: expect.any(String), size: 42, auth_token_hash: keys.authTokenHash })
    const days = (Date.parse(create.kwargs.not_after as string) - Date.now()) / 86_400_000
    expect(days).toBeCloseTo(7, 2)
    expect(JSON.stringify(create)).not.toContain(add.content_key as string)
  })

  it('makes a link for named users, with their rules', async () => {
    const service = cloud(() => [{ share_url: 'https://share.example/' }])
    const link = await createShare(service.session as never, machineSession as never, 'realm-1', 'machine-1', '/home/u/photos', {
      recipients: ['a@example.com'],
      expiresInDays: 1,
      maxDownloads: 3,
    })
    const id = machine.added[0]!.id
    expect(link).toBe(`https://share.example/s/${id}`)
    expect(machine.added[0]).toEqual({ id, path: '/home/u/photos', not_after: service.calls[0]!.kwargs.not_after })
    expect(service.calls[0]!.kwargs).toMatchObject({ recipients: ['a@example.com'], max_downloads: 3, size: 42 })
    expect(service.calls[0]!.kwargs).not.toHaveProperty('auth_token_hash')
  })

  it('takes the share back off the machine when the share service refuses it', async () => {
    const service = cloud(() => {
      throw new ApplicationError('io.xconn.error.share_limit', { args: ['At most 1000 active shares per user'] })
    })
    await expect(
      createShare(service.session as never, machineSession as never, 'realm-1', 'machine-1', '/x', options),
    ).rejects.toThrow('At most 1000 active shares per user')
    expect(machine.removed).toEqual([['com.deskconn.admin.share.remove', machine.added[0]!.id]])
  })

  it('never gives the machine the share when signed out of the cloud', async () => {
    const service = cloud(() => [], false)
    await expect(
      createShare(service.session as never, machineSession as never, 'realm-1', 'machine-1', '/x', options),
    ).rejects.toThrow('Signed out')
    expect(machine.added).toEqual([])
    expect(service.calls).toEqual([])
  })

  it('says so when the share service is down', async () => {
    const service = cloud(() => {
      throw new ApplicationError('wamp.error.no_such_procedure')
    })
    await expect(
      createShare(service.session as never, machineSession as never, 'realm-1', 'machine-1', '/x', options),
    ).rejects.toThrow('Sharing isn’t available right now')
    expect(machine.removed).toHaveLength(1)
  })

  it('leaves the share on the machine when the share service may have it: no answer', async () => {
    for (const err of [new ApplicationError('wamp.error.timeout'), new Error('connection closed')]) {
      const service = cloud(() => {
        throw err
      })
      await expect(
        createShare(service.session as never, machineSession as never, 'realm-1', 'machine-1', '/x', options),
      ).rejects.toBe(err)
    }
    expect(machine.removed).toEqual([])
  })

  it('never makes an ID that starts with "-"', () => {
    const real = crypto.getRandomValues.bind(crypto)
    const draws = [0xf9, 0xfb, 0x12]
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T) => {
      real(array as never)
      ;(array as unknown as Uint8Array)[0] = draws.shift()!
      return array
    })
    expect(newShareId()[0]).toBe(0x12)
    spy.mockRestore()
  })
})

describe('listShares and revokeShare', () => {
  it('read one share per argument, and revoke by ID', async () => {
    const service = cloud((procedure) => (procedure === 'com.deskconn.share.list' ? [{ id: 'a' }, { id: 'b' }] : []))
    expect((await listShares(service.session as never)).map((s) => s.id)).toEqual(['a', 'b'])
    await revokeShare(service.session as never, 'a')
    expect(service.calls.at(-1)).toMatchObject({ procedure: 'com.deskconn.share.revoke', args: ['a'] })
  })
})
