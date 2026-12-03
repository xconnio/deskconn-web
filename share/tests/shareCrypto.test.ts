import { describe, expect, it } from 'vitest'

import {
  base64url,
  clientSigned,
  decrypt,
  encrypt,
  hex,
  keyPair,
  linkKeys,
  parseToken,
  serverSigned,
  sharedSecret,
  sign,
  signingKeyPair,
  streamKeys,
  verify,
} from '../src/lib/shareCrypto'

// deskconn-share's SPEC.md test vectors.
const TOKEN = 'oKGio6SlpqeoqaqrrK2urwABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f'

describe('share keys', () => {
  it('match the spec vectors', async () => {
    const parsed = parseToken(TOKEN)
    expect(parsed?.shareId).toBe('oKGio6SlpqeoqaqrrK2urw')
    expect(hex(parsed!.secret)).toBe('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')

    const { ticket, contentKey } = await linkKeys(parsed!.secret)
    expect(ticket).toBe('cpgYcwIQ-_HowGvRJhaOkuWyG8YL1JL07WCGAdYgqC0')
    expect(hex(contentKey)).toBe('eb884a7bcf4110ef71d3d22189938cc71cdc037184af105b2cb1fdf4c100e9c1')
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ticket)))
    expect(hex(hash)).toBe('f015fdcfef4983f51ab7b23e460a78e5966854cb60a73ac5929794fe75f766e9')

    const keys = await streamKeys(new Uint8Array(32).fill(0x11), contentKey)
    expect(hex(keys.encryptKey)).toBe('29f49eef44055eedcad5a23a2407d57a157bf81443e8f4f39a46b775d8266eab')
    expect(hex(keys.decryptKey)).toBe('15af2630fb12c0bb4319723a1bb2bcd93d9449e8fc8c0d00ff1b938613d34c50')
  })

  it('refuses tokens that are not one', () => {
    for (const bad of ['', TOKEN.slice(1), TOKEN + 'A', TOKEN.replace('o', '+')]) {
      expect(parseToken(bad)).toBeNull()
    }
  })

  it('agree on both ends, and only with the content key', async () => {
    const client = keyPair()
    const server = keyPair()
    const contentKey = new Uint8Array(32).fill(7)
    const ours = await streamKeys(sharedSecret(client.privateKey, server.publicKey), contentKey)
    const theirs = await streamKeys(sharedSecret(server.privateKey, client.publicKey), contentKey)
    expect(decrypt(encrypt(new Uint8Array([1, 2, 3]), ours.encryptKey), theirs.encryptKey)).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    const without = await streamKeys(sharedSecret(client.privateKey, server.publicKey), null)
    expect(() => decrypt(encrypt(new Uint8Array([1]), without.encryptKey), theirs.encryptKey)).toThrow()
  })

  it('sign what the daemon checks', () => {
    const login = signingKeyPair()
    const pub = new Uint8Array(32).fill(5)
    const signature = sign(clientSigned('id', pub), login.privateKey)
    expect(verify(signature, clientSigned('id', pub), login.publicKey)).toBe(true)
    expect(verify(signature, serverSigned('id', pub, pub), login.publicKey)).toBe(false)
    expect(verify(signature, clientSigned('other', pub), login.publicKey)).toBe(false)
    expect(base64url(new Uint8Array([0xfb, 0xff]))).toBe('-_8')
  })
})
