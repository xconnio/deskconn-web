// Previews, as the web app's Files app shows them (FilePreviewModal.vue): images loaded whole,
// audio and video played by byte range through the service worker, so they start at once and seek.
import { getFilePreviewType, getMimeType } from '@/utils/fileTypes'
import { openMediaStream } from '@/utils/mediaStream'

import { registerSaver } from './download'
import type { Machine } from './share'
import { ShareError } from './shareStream'

export type Preview = 'image' | 'audio' | 'video'

/** Images larger than this are downloaded, not previewed, as in the Files app. */
export const MAX_IMAGE_PREVIEW = 100 * 1024 * 1024

export function previewOf(name: string): Preview | null {
  const type = getFilePreviewType(name)
  return type === 'image' || type === 'audio' || type === 'video' ? type : null
}

/** An object URL of the image, revoked by the caller. */
export async function imageUrl(machine: Machine, relPath: string, name: string, size: number): Promise<string> {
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
