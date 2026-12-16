// The open tabs, kept for this browser tab only, as their sessions' tokens are (terminalStream.ts):
// a refresh attaches to the same shells, and another browser tab starts with none.
const KEY = 'deskconn-terminal-tabs'

interface SavedTab {
  realm: string
  session: string
  title: string
}

export function loadTabs(): { tabs: SavedTab[]; active: number } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? '')
    const tabs = (saved.tabs as SavedTab[]).map(({ realm, session, title }) => ({
      realm: String(realm), session: String(session), title: String(title),
    }))
    return { tabs, active: Number(saved.active) }
  } catch {
    return { tabs: [], active: -1 }
  }
}

export function saveTabs(tabs: SavedTab[], active: number) {
  const saved = tabs.map(({ realm, session, title }) => ({ realm, session, title }))
  sessionStorage.setItem(KEY, JSON.stringify({ tabs: saved, active }))
}
