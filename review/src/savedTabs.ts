// The open tabs, kept for this browser tab only: a refresh reopens the same folders and files.
// Only which ones, never their contents: unsaved edits aren't kept.
const KEY = 'deskconn-review-tabs'

/** What a tab has open, as TextEditor takes and reports it. */
export interface OpenFiles {
  initialFolder?: string
  openFiles?: { path: string; name: string; size: number }[]
  activeFile?: string
}
type SavedTab = OpenFiles & { realm: string }

export function loadTabs(): { tabs: SavedTab[]; active: number } {
  try {
    const { tabs, active } = JSON.parse(sessionStorage.getItem(KEY) ?? '')
    return { tabs: Array.isArray(tabs) ? tabs : [], active: Number(active) }
  } catch {
    return { tabs: [], active: -1 }
  }
}

export function saveTabs(tabs: SavedTab[], active: number) {
  sessionStorage.setItem(KEY, JSON.stringify({ tabs, active }))
}
