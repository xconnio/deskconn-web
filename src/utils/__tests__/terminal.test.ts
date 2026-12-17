import { beforeAll, describe, expect, it, vi } from 'vitest'

const key = (key: string, code: string, mods = '') => ({
  key, code,
  ctrlKey: mods.includes('c'), shiftKey: mods.includes('s'), altKey: mods.includes('a'), metaKey: mods.includes('m'),
})

describe('terminal keys', async () => {
  const { terminalAction, tabAction, moved, groupedByRealm } = await import('../terminalKeys')

  it('leaves the shell its keys', () => {
    expect(terminalAction(key('c', 'KeyC', 'c'), false)).toBeNull()
    expect(terminalAction(key('l', 'KeyL', 'c'), false)).toBeNull()
    expect(terminalAction(key('f', 'KeyF', 'c'), true)).toBeNull()
    expect(terminalAction(key('-', 'Minus'), false)).toBeNull()
  })

  it('has its own', () => {
    expect(terminalAction(key('F', 'KeyF', 'cs'), false)).toBe('find')
    expect(terminalAction(key('L', 'KeyL', 'cs'), false)).toBe('clear')
    expect(terminalAction(key('L', 'KeyL', 'csa'), false)).toBe('reset')
    expect(terminalAction(key('k', 'KeyK', 'm'), true)).toBe('clear')
    expect(terminalAction(key('k', 'KeyK', 'ma'), true)).toBe('reset')
    // The command palette's.
    expect(terminalAction(key('K', 'KeyK', 'ms'), true)).toBeNull()
    expect(terminalAction(key('+', 'Equal', 'cs'), false)).toBe('larger')
    expect(terminalAction(key('0', 'Digit0', 'c'), false)).toBe('default-size')
  })

  it('shows, moves and groups tabs', () => {
    expect(tabAction(key('1', 'Digit1', 'a'), false)).toEqual({ show: 0 })
    expect(tabAction(key('0', 'Digit0', 'a'), false)).toEqual({ show: 9 })
    expect(tabAction(key('ArrowLeft', 'ArrowLeft', 'cs'), false)).toEqual({ move: -1 })
    expect(tabAction(key('ArrowLeft', 'ArrowLeft', 'c'), false)).toBeNull()
    expect(moved(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(moved(['a'], 0, 1)).toBeNull()
    const tabs = ['x1', 'y1', 'x2', 'y2'].map((id) => ({ id, realm: id[0]! }))
    expect(groupedByRealm(tabs).map((t) => t.id)).toEqual(['x1', 'x2', 'y1', 'y2'])
  })
})

describe('terminal settings', () => {
  let parseSettings: typeof import('../terminalSettings').parseSettings
  beforeAll(async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    ;({ parseSettings } = await import('../terminalSettings'))
  })

  it('falls back to the defaults, setting by setting', () => {
    const defaults = { fontSize: 14, scrollback: 10_000, theme: 'default' }
    for (const json of [null, '', 'null', '{}', '{"theme":"toString","scrollback":-1,"fontSize":"x"}']) {
      expect(parseSettings(json)).toEqual(defaults)
    }
    expect(parseSettings('{"fontSize":99,"theme":"ubuntu"}')).toEqual({ ...defaults, fontSize: 40, theme: 'ubuntu' })
  })
})
