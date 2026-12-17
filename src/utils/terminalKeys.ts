import { isMac } from '@/stores/commandPalette'

// deskconn-terminal's keys, but for those browsers keep for themselves (new, close and next tab).

export type TerminalAction =
  | 'copy' | 'paste' | 'select-all' | 'find' | 'clear' | 'reset' | 'settings' | 'larger' | 'smaller' | 'default-size'

type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>

const LETTERS: Record<string, TerminalAction> = { KeyC: 'copy', KeyV: 'paste', KeyA: 'select-all', KeyF: 'find' }

/** What a key pressed in a terminal does, unless it's for the shell. */
export function terminalAction(e: Keys, mac = isMac): TerminalAction | null {
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null
  if (!e.altKey) {
    if (e.key === '=' || e.key === '+') return 'larger'
    if (!e.shiftKey) {
      if (e.key === '-') return 'smaller'
      if (e.key === '0') return 'default-size'
      if (e.key === ',') return 'settings'
    }
  }
  // Linux's letters take Shift, as Ctrl alone is the shell's; macOS's don't.
  if (e.shiftKey === mac) return null
  if (e.code === (mac ? 'KeyK' : 'KeyL')) return e.altKey ? 'reset' : 'clear'
  return e.altKey ? null : (LETTERS[e.code] ?? null)
}

export type TabAction = { show: number } | { move: -1 | 1 } | 'group'

/** What a key does to the tabs; Alt+1 to Alt+9, and Alt+0 for the tenth, show one by its index. */
export function tabAction(e: Keys, mac = isMac): TabAction | null {
  if (e.altKey && !e.ctrlKey && !e.metaKey && /^[0-9]$/.test(e.key)) return { show: (Number(e.key) + 9) % 10 }
  if (e.altKey || !e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return null
  if (e.key === 'ArrowLeft') return { move: -1 }
  if (e.key === 'ArrowRight') return { move: 1 }
  return e.code === 'KeyG' ? 'group' : null
}

/** How menus show the keys of what the terminal does. */
export const KEY_LABELS = isMac
  ? { copy: '⌘C', paste: '⌘V', 'select-all': '⌘A', find: '⌘F', clear: '⌘K', reset: '⌥⌘K', settings: '⌘,', group: '⇧⌘G' }
  : {
      copy: 'Ctrl+Shift+C', paste: 'Ctrl+Shift+V', 'select-all': 'Ctrl+Shift+A', find: 'Ctrl+Shift+F',
      clear: 'Ctrl+Shift+L', reset: 'Ctrl+Alt+Shift+L', settings: 'Ctrl+,', group: 'Ctrl+Shift+G',
    }

/** Moves the item at from to to, as a copy; null if either is out of range. */
export function moved<T>(items: T[], from: number, to: number): T[] | null {
  if (!(from in items) || !(to in items)) return null
  const result = [...items]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}

/** Items of the same machine together, the machines in the order they first appear. */
export function groupedByRealm<T extends { realm: string }>(items: T[]): T[] {
  const realms = [...new Set(items.map((t) => t.realm))]
  return realms.flatMap((realm) => items.filter((t) => t.realm === realm))
}
