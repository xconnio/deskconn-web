// Previews, as the web app's Files app shows them (FilePreviewModal.vue): images, PDFs and text
// loaded whole, audio and video played by byte range through the service worker, so they start at
// once and seek. A file of no known type is shown as text when it reads as text (isReadable).
import { getFilePreviewType, getMimeType } from '@/utils/fileTypes'
import { openMediaStream } from '@/utils/mediaStream'

import { registerSaver } from './download'
import type { Machine } from './share'
import { ShareError } from './shareStream'

export type Preview = 'image' | 'audio' | 'video' | 'pdf' | 'text'

/** Images and PDFs larger than this are downloaded, not previewed, as in the Files app. */
export const MAX_IMAGE_PREVIEW = 100 * 1024 * 1024
/** Text larger than this is downloaded, as in the Files app. */
export const MAX_TEXT_PREVIEW = 5 * 1024 * 1024
// How much of a file isReadable looks at, as git does to tell text from binary.
const SNIFF_BYTES = 8000

export function previewOf(name: string): Preview | null {
  const type = getFilePreviewType(name)
  return type === 'none' ? null : type
}

/** The most a preview of this type loads whole. */
export function maxPreview(type: Preview): number {
  return type === 'text' ? MAX_TEXT_PREVIEW : MAX_IMAGE_PREVIEW
}

/** Whether a file of no known type reads as text: its start has no NUL bytes and is UTF-8. */
export async function isReadable(machine: Machine, relPath: string, size: number): Promise<boolean> {
  if (size > MAX_TEXT_PREVIEW) return false
  const head = await bytes(await (await machine.get()).read(relPath, 0, Math.min(size, SNIFF_BYTES)))
  if (head.includes(0)) return false
  try {
    // stream: a character cut off at the end isn't an error.
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true })
    return true
  } catch {
    return false
  }
}

/** The file as text. */
export async function textOf(machine: Machine, relPath: string, size: number): Promise<string> {
  return new TextDecoder().decode(await bytes(await (await machine.get()).read(relPath, 0, size)))
}

async function bytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** An object URL of the image or PDF, revoked by the caller. */
export async function blobUrl(machine: Machine, relPath: string, name: string, size: number): Promise<string> {
  const stream = await (await machine.get()).read(relPath, 0, size)
  const blob = await new Response(stream).blob()
  return URL.createObjectURL(new Blob([blob], { type: getMimeType(name) }))
}

/** A same-origin URL for a <video> or <audio> to play relPath from; close() stops it. */
export async function mediaUrl(
  machine: Machine,
  relPath: string,
  name: string,
  size: number,
): Promise<{ url: string; close: () => void }> {
  const sw = await registerSaver()
  if (!sw) throw new ShareError('no_player', 'This browser can’t play it here: download it instead.')
  return openMediaStream(sw, name, size, getMimeType(name), async (offset, length) =>
    (await machine.get()).read(relPath, offset, length),
  )
}
