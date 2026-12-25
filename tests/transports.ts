import { reactive } from 'vue'
import { AnonymousAuthenticator, Result } from '@xconnio/xconn'
import { connectTransport } from '../src/services/xconn'
import { ManagedSession } from '../src/services/managedSession'

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

export async function exercise(server: Record<string, string>) {
  const cert = Uint8Array.from(server.webtransport_certificate!.match(/../g)!, (hex) =>
    parseInt(hex, 16),
  )
  const hash = await crypto.subtle.digest('SHA-256', cert)
  const open = (realm: string) => connectTransport(
    server.webtransport!, realm, new AnonymousAuthenticator(), [{ algorithm: 'sha-256', value: hash }],
  )
  const fallback = await connectTransport(
    'xconn://' + new URL(server.ws!).host, 'realm', new AnonymousAuthenticator(), [],
  )
  try {
    check(fallback.native.transport === 'yamux', 'Expected Yamux over WebSocket')
    const stream = await fallback.openRPCStream('rpc.stream')
    const writer = stream.writable.getWriter()
    const reader = stream.readable.getReader()
    await writer.write(new Uint8Array([0, 255, 42]))
    check((await reader.read()).value?.join() === '0,255,42', 'Fallback bytes changed')
    await reader.cancel()
    await writer.abort()
  } finally {
    await fallback.leave()
  }

  const routed = await open('realm')
  check(routed.native.transport === 'webtransport', 'Expected WebTransport')
  check(reactive({ session: routed }).session === routed, 'Vue proxied a native transport owner')
  let stage = 'routed RPC'
  try {
    check(
      (await routed.call('echo', ['hello'], { binary: new Uint8Array([0, 255]) })).args[0] ===
        'hello',
      'RPC arguments changed',
    )
    stage = 'relay stream'
    const stream = await routed.openRPCStream('rpc.stream')
    const writer = stream.writable.getWriter()
    const reader = stream.readable.getReader()
    stage = 'relay write'
    await writer.write(new Uint8Array([0, 255, 42]))
    stage = 'relay read'
    const reply = await reader.read()
    check(reply.value?.join() === '0,255,42', 'Relay bytes changed')
    // DeskConn ends its shell/file record protocols by canceling the stream.
    await reader.cancel()
    await writer.abort()
    reader.releaseLock()
    writer.releaseLock()

    // The fixture's "edge" realm answers app.path on both paths, and advertises the direct one.
    stage = 'managed session'
    const machine = await open('edge')
    await machine.native.register('com.deskconn.ping', () => new Result())
    const hub = await open('edge')
    const modes: boolean[] = []
    const session = new ManagedSession(
      hub, async () => new AnonymousAuthenticator(), (direct) => modes.push(direct))
    let disconnects = 0
    session.onDisconnect(() => { disconnects++ })
    const path = async () => (await session.call('app.path')).args[0]
    const direct = async () => {
      for (let i = 0; i < 1000 && !modes.at(-1); i++) await new Promise((r) => setTimeout(r, 10))
      check(modes.at(-1), 'Direct session was not negotiated')
    }
    try {
      check((await path()) === 'routed', 'The session waited for WebRTC')
      let events = 0
      await session.native.subscribe('app.event', () => { events++ })
      await direct()
      check((await path()) === 'direct', 'Calls did not move to WebRTC')

      stage = 'progressive RPC'
      const native = session.pin().native as ReturnType<typeof session.pin>['native'] & {
        connection: { close(): Promise<void> }
      }
      await native.register('app.progress', async (invocation) => {
        await invocation.sendProgress(['first'])
        await invocation.sendProgress(['second'])
        return new Result(['done'])
      })
      const call = await session.callProgress('app.progress')
      const chunks: unknown[] = []
      call.registerProgress((value) => chunks.push(value.args[0]))
      check((await call.finalResultPromise).args[0] === 'done', 'Progressive final result lost')
      check(chunks.join() === 'first,second', 'Progressive chunks reordered')

      stage = 'direct stream'
      const upload = await session.openRPCStream('rpc.upload', true)
      const input = upload.writable.getWriter()
      const output = upload.readable.getReader()
      await input.write(new Uint8Array([1, 2, 3]))
      check((await output.read()).value?.join() === '1,2,3', 'Direct stream bytes changed')

      stage = 'fallback'
      const ended = output.read().then(({ done }) => done, () => true)
      await native.connection.close()
      check(await ended, 'A stream outlived its direct session')
      check((await path()) === 'routed', 'Calls did not fall back')
      await machine.native.publish('app.event').acknowledge()
      await direct()
      check((await path()) === 'direct', 'WebRTC was not negotiated again')
      check(events === 1, 'The subscription did not survive the fallback')
      check(disconnects === 0 && session.isConnected(), 'Losing WebRTC closed the session')
    } finally {
      await session.leave()
      await machine.leave()
    }
    check(disconnects === 1 && !hub.isConnected(), 'Leaving left a session open')
    check(routed.isConnected(), 'Leaving a desktop closed the routed session')
    return { rpc: true, relay: true, webrtc: true, progressiveResults: true }
  } catch (error) {
    throw new Error(`${stage}: ${String(error)}`, { cause: error })
  } finally {
    await routed.leave()
  }
}
