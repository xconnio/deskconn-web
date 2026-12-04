import { describe, expect, it } from 'vitest'

import { startStreamBridge } from '../mediaStream'

// The service worker's side of the bridge: asks for ranges and collects what comes back.
function worker() {
  const channel = new MessageChannel()
  const got = new Map<number, { chunks: number[][]; done?: boolean; error?: string }>()
  const settled = new Map<number, () => void>()
  channel.port2.onmessage = ({ data }) => {
    const req = got.get(data.reqID) ?? { chunks: [] }
    got.set(data.reqID, req)
    if (data.type === 'chunk') req.chunks.push([...new Uint8Array(data.chunk)])
    if (data.type === 'range-done') req.done = true
    if (data.type === 'error') req.error = data.message
    if (data.type !== 'chunk') settled.get(data.reqID)?.()
  }
  const ask = (reqID: number, offset: number, length: number) =>
    new Promise<void>((resolve) => {
      settled.set(reqID, resolve)
      channel.port2.postMessage({ type: 'range-request', reqID, offset, length })
    })
  const cancel = (reqID: number) => channel.port2.postMessage({ type: 'cancel', reqID })
  return { port: channel.port1, ask, cancel, got, close: () => channel.port2.close() }
}

describe('startStreamBridge', () => {
  it('answers each range request with what readRange reads, and passes failures on', async () => {
    const file = Uint8Array.from({ length: 10 }, (_, i) => i)
    const sw = worker()
    const stop = startStreamBridge(sw.port, async (offset, length) => {
      if (offset >= file.length) throw new Error('range outside the file')
      return new Response(file.slice(offset, offset + length)).body!
    })
    await Promise.all([sw.ask(1, 2, 3), sw.ask(2, 8, 2)])
    expect(sw.got.get(1)).toEqual({ chunks: [[2, 3, 4]], done: true })
    expect(sw.got.get(2)).toEqual({ chunks: [[8, 9]], done: true })
    await sw.ask(3, 20, 1)
    expect(sw.got.get(3)?.error).toBe('range outside the file')
    stop()
    sw.close()
  })

  it('stops a range cancelled while it was still being opened', async () => {
    const sw = worker()
    let opened!: () => void
    const opening = new Promise<void>((resolve) => (opened = resolve))
    let cancelled = false
    let left = 100 // a big range, in chunks
    const stop = startStreamBridge(sw.port, async () => {
      await opening
      return new ReadableStream<Uint8Array>({
        pull: (controller) => (left-- > 0 ? controller.enqueue(new Uint8Array(1024)) : controller.close()),
        cancel: () => void (cancelled = true),
      })
    })
    void sw.ask(1, 0, 8 << 20)
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The seek: cancelled before readRange answered.
    sw.cancel(1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    opened()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(cancelled).toBe(true)
    stop()
    sw.close()
  })
})
