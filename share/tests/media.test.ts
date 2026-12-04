import { describe, expect, it } from 'vitest'

import { isReadable, MAX_TEXT_PREVIEW, previewOf, textOf } from '../src/lib/media'
import type { Machine } from '../src/lib/share'

// A machine serving one file, recording what was read.
function serving(content: Uint8Array) {
  const reads: [number, number][] = []
  const machine = {
    get: async () => ({
      read: async (_: string, offset: number, length: number) => {
        reads.push([offset, length])
        return new Response(content.slice(offset, offset + length)).body!
      },
    }),
  } as unknown as Machine
  return { machine, reads }
}

const utf8 = (text: string) => new TextEncoder().encode(text)

describe('previews', () => {
  it('knows text and PDFs by name, as the Files app does', () => {
    expect(previewOf('notes.md')).toBe('text')
    expect(previewOf('report.pdf')).toBe('pdf')
    expect(previewOf('Makefile')).toBeNull()
  })

  it('shows a file of no known type as text when it reads as text', async () => {
    const text = serving(utf8('all: build\n\tgo build ./… ✓\n'))
    expect(await isReadable(text.machine, 'Makefile', 30)).toBe(true)
    expect(await textOf(text.machine, 'Makefile', 30)).toContain('go build')

    expect(await isReadable(serving(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1])).machine, 'a.out', 6)).toBe(false)
    expect(await isReadable(serving(new Uint8Array([0xff, 0xfe, 0x41])).machine, 'latin', 3)).toBe(false)
  })

  it('looks only at the start, where a character may be cut off', async () => {
    // 'é' is two bytes: 8000 bytes in, the second is cut off.
    const long = utf8('a'.repeat(7999) + 'é'.repeat(1000))
    const { machine, reads } = serving(long)
    expect(await isReadable(machine, 'long.txt', long.length)).toBe(true)
    expect(reads).toEqual([[0, 8000]])
    // Too big to show: not even read.
    expect(await isReadable(machine, 'huge', MAX_TEXT_PREVIEW + 1)).toBe(false)
    expect(reads).toHaveLength(1)
  })
})
