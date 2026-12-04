import { afterEach, describe, expect, it, vi } from 'vitest'

import { streamFetch, streamMessage } from '../swStream'

afterEach(() => vi.useRealTimers())

describe('streamFetch', () => {
  it('asks the page for a stream it lost (a restarted worker), and fails instead of hanging', async () => {
    vi.useFakeTimers()
    const asked: unknown[] = []
    const clients = { matchAll: async () => [{ postMessage: (m: unknown) => asked.push(m) }] }
    const fetch = (id: string) =>
      streamFetch(new URL(`https://x/_stream/${id}/a.mp4`), new Request('https://x', { headers: { Range: 'bytes=0-1' } }), clients)!

    // The page answers by registering the stream again; the fetch then gets its range. Asked
    // once for two waiting fetches: a second registration would close the first's connection.
    const answered = fetch('lost')
    const alsoWaiting = fetch('lost')
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toEqual([{ type: 'stream-lost', id: 'lost' }])
    const channel = new MessageChannel()
    channel.port2.onmessage = ({ data }) => {
      channel.port2.postMessage({ type: 'chunk', reqID: data.reqID, chunk: new Uint8Array([7, 8]).buffer })
      channel.port2.postMessage({ type: 'range-done', reqID: data.reqID })
    }
    streamMessage({ type: 'stream-init', id: 'lost', size: 10, mimeType: 'video/mp4' }, [channel.port1])
    vi.useRealTimers()
    const response = await answered
    expect(response.status).toBe(206)
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([7, 8])
    expect((await alsoWaiting).status).toBe(206)
    channel.port2.close()

    // No page has it: an error, not a fetch that never ends.
    vi.useFakeTimers()
    const unanswered = fetch('gone')
    await vi.advanceTimersByTimeAsync(11_000)
    expect((await unanswered).type).toBe('error')
  })
})
