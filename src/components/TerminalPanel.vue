<script setup lang="ts">
import { ref, shallowRef, onMounted, onUnmounted, computed, inject, nextTick, watch } from 'vue'
import { isMac, type Command } from '@/stores/commandPalette'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import '@/assets/fonts/jetbrains-mono.css'
import { type Session } from '@/services/xconn'
import { useSessionCacheStore } from '@/stores/sessionCache'
import { floatingWindowToolbarKey } from '@/composables/floatingWindowToolbar'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import type { CloseConfirm } from '@/composables/useWindowManager'
import TabStrip from '@/components/TabStrip.vue'
import TerminalFind from '@/components/TerminalFind.vue'
import TerminalMenu, { type TerminalMenuItem } from '@/components/TerminalMenu.vue'
import TerminalSettings from '@/components/TerminalSettings.vue'
import { openShell, type ShellExec, type ShellHandle } from '@/services/shellStream'
import {
  openTerminal, terminateTerminal, listTerminals, savedToken, saveToken, PREPARE_SNAPSHOT, isUnsupported,
  TerminalRefusedError, type TerminalAttachment, type TerminalEnd, type TerminalRequest,
} from '@/services/terminalStream'
import { useAuthStore } from '@/stores/auth'
import { KEY_LABELS, moved, tabAction, terminalAction, type TerminalAction } from '@/utils/terminalKeys'
import { clampFontSize, DEFAULT_FONT_SIZE, terminalCssVars, terminalSettings, terminalTheme, xtermTheme } from '@/utils/terminalSettings'
import { BACKEND_UPDATE_MESSAGE, isDataChannelClosedError, formatDesktopError } from '@/utils/desktopError'

// exec runs in the first tab only; later tabs are plain shells.
// initialTabs and initialActiveTab reopen as many tabs, on the same one: each attaches
// again to its session in initialSessions, if it has one, or starts a new shell.
//
// A tab's shell is a persistent session on the machine (see terminalStream.ts): a refresh,
// a dropped connection or the window going away without being closed (leaving the machine,
// signing out) only detaches from it, and it's attached again. Closing a tab or the window
// ends it; "Detach tab" closes the tab and leaves it running. An exec command, and every
// shell on a deskconnd without persistent sessions, runs as a plain shell that ends with
// its stream instead.
const props = defineProps<{
  realm: string
  desktopName: string
  embedded?: boolean
  focused?: boolean
  exec?: ShellExec
  initialTabs?: number
  initialActiveTab?: number
  initialSessions?: string[]
  /** One shell and no tab strip: the terminal site (terminal/) has tabs of its own, a panel in each. */
  single?: boolean
  /** Starts the first tab's new shell in this session's directory. */
  prevSession?: string
}>()
const emit = defineEmits<{
  close: []
  // Saved with the window.
  'update-props': [props: { initialTabs: number; initialActiveTab: number; initialSessions: string[] }]
  // The active tab's shell title (e.g. "user@host: ~"), '' until its shell sets one.
  title: [title: string]
}>()

const sessionCacheStore = useSessionCacheStore()
const authStore = useAuthStore()

// Absent when there's no FloatingWindow ancestor — the tab bar then renders
// inline instead of teleporting (see floatingWindowToolbar.ts).
const toolbarHostRef = inject(floatingWindowToolbarKey)
const toolbarTarget = computed(() => toolbarHostRef?.value ?? null)
const panelRef = ref<HTMLDivElement | null>(null)
const keybarRef = ref<HTMLDivElement | null>(null)

const enc = new TextEncoder()

// Waiting on Enter: to take the session over from elsewhere, start a new one in place of
// one that ended, or try again.
type PendingAction = 'takeover' | 'new' | 'retry'

interface TabState {
  id: number
  num: number
  label: string
  // A plain shell's ID, or a persistent session's.
  shellId: string
  prevShellId: string
  // A persistent session's: its attachment's token, and the output offset the terminal
  // has seen up to, once it has any.
  token: string
  seen: number | undefined
  pending: PendingAction | null
  term: Terminal | null
  fitAddon: FitAddon | null
  search: SearchAddon | null
  session: Session | null
  conn: ShellHandle | TerminalAttachment | null
  persistent: boolean
  closed: boolean
  shellTitle: string
}

const tabs = shallowRef<TabState[]>([])
const activeTabId = ref(-1)
let nextTabId = 0
const termElMap = new Map<number, HTMLDivElement>()
const stripTabs = computed(() => tabs.value.map((t) => ({ id: t.id, label: t.label })))

const activeTab = computed(() => tabs.value.find(t => t.id === activeTabId.value) ?? null)
// Reads tabs.value itself: a title change re-assigns it but keeps the same tab object,
// which activeTab's computed wouldn't pass on.
watch(() => tabs.value.find(t => t.id === activeTabId.value)?.shellTitle ?? '', (title) => emit('title', title))

let keybarResizeObserver: ResizeObserver | null = null
let panelResizeObserver: ResizeObserver | null = null
let previousBodyOverflow = ''
let previousHtmlOverflow = ''
let previousBodyOverscrollBehavior = ''
let previousHtmlOverscrollBehavior = ''
let touchScrollLastY: number | null = null
let touchStartPoint: { x: number; y: number } | null = null
let longPressTimer: ReturnType<typeof setTimeout> | undefined
// Buffer offsets (inclusive) of the long-pressed word; set while the finger is still down.
let selectAnchor: { start: number; end: number } | null = null
let handleDrag: { which: 'start' | 'end'; dx: number; dy: number } | null = null

// Phones only: tablets, iPads and Chromebooks have touch too but a screen whose short side is >= 600px (Android sw600dp tablet cutoff).
const isMobile = computed(
  () =>
    ('ontouchstart' in window || navigator.maxTouchPoints > 0) &&
    Math.min(window.screen.width, window.screen.height) < 600,
)
const ctrlActive = ref(false)
const panelViewportHeight = ref<number | null>(null)
const keybarHeight = ref(0)
const pressedKeys = ref<string[]>([])
const terminalInsetBottom = computed(() => (isMobile.value ? keybarHeight.value : 0))
const terminalPanelStyle = computed(() =>
  isMobile.value && panelViewportHeight.value !== null
    ? { ...terminalCssVars.value, height: `${panelViewportHeight.value}px` }
    : terminalCssVars.value,
)

function createTabState(prevShellId = '', shellId = ''): TabState {
  const used = new Set(tabs.value.map(t => t.num))
  let n = 1
  while (used.has(n)) n++
  return {
    id: nextTabId++,
    num: n,
    label: `Terminal ${n}`,
    shellId,
    prevShellId,
    token: shellId ? savedToken(shellId) : '',
    seen: undefined,
    pending: null,
    term: null,
    fitAddon: null,
    search: null,
    session: null,
    conn: null,
    persistent: !!shellId,
    closed: false,
    shellTitle: '',
  }
}

function registerTermEl(id: number, el: unknown) {
  if (el instanceof HTMLDivElement) {
    termElMap.set(id, el)
  } else {
    termElMap.delete(id)
  }
}

function sendSize(tab: TabState) {
  if (!tab.term || !tab.conn) return
  tab.conn.resize(tab.term.cols, tab.term.rows)
}

function handleResizeTab(tab: TabState) {
  if (!tab.fitAddon) return
  tab.fitAddon.fit()
  sendSize(tab)
}

const handleResize = () => {
  const tab = activeTab.value
  if (tab) handleResizeTab(tab)
}

function handleTerminalInput(tab: TabState, data: string) {
  if (tab.closed) return
  if (tab.pending) {
    if (data === '\r') void runPending(tab)
    return
  }
  if (!tab.conn) return

  let input = data
  if (ctrlActive.value && data.length === 1) {
    const code = data.toUpperCase().charCodeAt(0) - 64
    input = code > 0 && code < 32 ? String.fromCharCode(code) : data
    ctrlActive.value = false
  }

  tab.conn.send(enc.encode(input))
}

// end: whether a persistent session is to end too, or only be detached from. A plain
// shell always ends with its stream.
function cleanupTab(tab: TabState, end: boolean) {
  if (tab.closed) return
  tab.closed = true
  tab.term?.dispose()
  if (tab.persistent) {
    const conn = tab.conn as TerminalAttachment | null
    if (end) {
      conn?.close()
      if (tab.shellId) void terminate(tab.shellId)
    } else {
      conn?.detach()
    }
  } else {
    // Interrupt any foreground process (top, a stuck command, ...) so it exits
    // promptly on the pty hangup below, instead of leaving it running until
    // the process notices on its own.
    tab.conn?.send(enc.encode('\x03'))
    tab.conn?.close()
  }
  tab.conn = null
  tab.session = null
}

// Over a fresh session if need be: the tab's may be gone by now.
async function terminate(id: string) {
  saveToken(id, '')
  try {
    const session = await sessionCacheStore.acquire(props.realm)
    if (session) await terminateTerminal(session, props.realm, id)
  } catch (err) {
    console.warn(`terminal: could not end session ${id}:`, err)
  }
}

function notice(tab: TabState, message: string) {
  tab.term?.write(`\x1b[0m\r\n\x1b[2m[deskconn] ${message}\x1b[0m\r\n`)
}

async function startShell(tab: TabState) {
  if (!tab.session || !tab.term) return
  const exec = tab.id === 0 ? props.exec : undefined
  if (exec?.command) return startPlainShell(tab, exec)
  if (tab.shellId) {
    await connectTerminal(tab, { op: 'attach', session: tab.shellId, token: tab.token || undefined })
    return
  }
  const result = await connectTerminal(tab, { op: 'create', dir: exec?.dir, prev_session: tab.prevShellId || undefined })
  // A deskconnd without persistent sessions.
  if (result instanceof Error && isUnsupported(result)) {
    tab.term.reset()
    await startPlainShell(tab, tab.prevShellId ? { command: '', prev_shell: tab.prevShellId } : undefined)
  }
}

async function startPlainShell(tab: TabState, exec?: ShellExec) {
  if (!tab.session || !tab.term) return
  tab.persistent = false
  try {
    const conn = await openShell(
      tab.session, props.realm, tab.term.cols, tab.term.rows,
      (bytes) => { if (!tab.closed) tab.term?.write(bytes) },
      () => { if (!tab.closed) closeTab(tab.id) },
      undefined,
      exec,
    )
    if (tab.closed) { conn.close(); return }
    tab.conn = conn
    tab.shellId = conn.shellId
  } catch (err) {
    if (tab.closed) return
    if (isDataChannelClosedError(err)) sessionCacheStore.reportUnreachable(props.realm, tab.session)
    tab.term.write(formatDesktopError(err, `Shell error: ${err}`))
  }
}

// Creates or attaches to the tab's persistent session, and serves it until it ends.
// Returns 'ok', the code the machine refused with, or the error it failed with; each is
// told to the user in the terminal, except, if quiet, the machine not being reachable.
async function connectTerminal(
  tab: TabState, req: TerminalRequest, quiet = false, signal?: AbortSignal,
): Promise<'ok' | string | Error> {
  const term = tab.term
  if (!term || tab.closed) return 'ok'
  tab.pending = null
  tab.persistent = true
  try {
    tab.session = await sessionCacheStore.acquire(props.realm)
    if (!tab.session) throw new Error('Connection failed.')
    const restoring = req.op === 'attach'
    if (restoring) req.since = tab.seen
    const conn = await openTerminal(tab.session, props.realm, { ...req, cols: term.cols, rows: term.rows }, signal)
    sessionCacheStore.reportReachable(props.realm)
    if (tab.closed) {
      // Closed while it was being made: nothing knows the new session to attach to it again.
      if (req.op === 'create') { conn.close(); void terminate(conn.session) } else conn.detach()
      return 'ok'
    }
    tab.conn = conn
    tab.shellId = conn.session
    tab.token = conn.token
    saveToken(conn.session, conn.token)
    tabs.value = [...tabs.value]
    if (restoring) {
      term.write(PREPARE_SNAPSHOT)
      if (conn.historyGap) {
        notice(tab, 'Some output while disconnected is no longer kept.')
        // The snapshot clears the screen: what's on it, the notice too, goes to the
        // scrollback first.
        term.write('\r\n'.repeat(term.rows))
      }
    }
    conn.start(
      (bytes) => {
        if (tab.closed || tab.conn !== conn) return
        term.write(bytes)
        tab.seen = conn.seen
      },
      (end) => { if (!tab.closed && tab.conn === conn) onTerminalEnd(tab, end) },
    )
    tab.seen = conn.seen
    return 'ok'
  } catch (err) {
    if (tab.closed) return 'ok'
    if (!(err instanceof TerminalRefusedError)) {
      if (isDataChannelClosedError(err)) sessionCacheStore.reportUnreachable(props.realm, tab.session)
      // Shown by startShell's fallback instead.
      if (!quiet && !isUnsupported(err)) {
        notice(tab, `Could not connect: ${err instanceof Error ? err.message : err}`)
        offerRetry(tab)
      }
      return err instanceof Error ? err : new Error(String(err))
    }
    switch (err.code) {
      case 'attached':
        notice(tab, 'This session is open elsewhere.')
        setPending(tab, 'takeover', 'Press Enter to take it over here.')
        break
      case 'not_found':
        forgetSession(tab)
        notice(tab, 'This session has ended.')
        setPending(tab, 'new', 'Press Enter to start a new shell.')
        break
      case 'denied':
        notice(tab, 'Your access to this machine was revoked.')
        break
      case 'disabled':
        notice(tab, 'The terminal is disabled on this machine.')
        break
      case 'unavailable':
        if (quiet) break
        notice(tab, `The session can't be reached: ${err.message}`)
        offerRetry(tab)
        break
      default:
        notice(tab, err.message)
        offerRetry(tab)
    }
    return err.code
  }
}

// Attaching to the tab's session again, or, as it has none (its create failed), making one.
function offerRetry(tab: TabState) {
  if (tab.shellId) setPending(tab, 'retry', 'Press Enter to try again.')
  else setPending(tab, 'new', 'Press Enter to start a new shell.')
}

function setPending(tab: TabState, action: PendingAction, prompt: string) {
  tab.pending = action
  notice(tab, prompt)
}

function forgetSession(tab: TabState) {
  if (tab.shellId) saveToken(tab.shellId, '')
  tab.shellId = ''
  tab.token = ''
  tab.seen = undefined
  tab.conn = null
  tabs.value = [...tabs.value]
}

async function runPending(tab: TabState) {
  const action = tab.pending
  tab.pending = null
  if (action === 'new') {
    tab.term?.reset()
    await connectTerminal(tab, { op: 'create' })
  } else if (action === 'takeover') {
    await connectTerminal(tab, { op: 'attach', session: tab.shellId, takeover: true })
  } else if (action === 'retry') {
    await reconnect(tab, 'Reconnecting…')
  }
}

function onTerminalEnd(tab: TabState, end: TerminalEnd) {
  tab.conn = null
  if (end.kind === 'exit') {
    forgetSession(tab)
    if (end.denied) notice(tab, 'Your access to this machine was revoked.')
    else closeTab(tab.id)
  } else if (end.kind === 'displaced') {
    notice(tab, 'This session was opened elsewhere.')
    setPending(tab, 'takeover', 'Press Enter to take it back.')
  } else {
    void reconnect(tab)
  }
}

const RECONNECT_TIMEOUT_MS = 5 * 60_000
const RECONNECT_WAIT_MAX_MS = 5_000
// One try's longest wait, and how old a try must be for the machine being reached again
// meanwhile to cut it short: it's then likely stuck on the session that went away.
const RECONNECT_TRY_MS = 10_000
const RECONNECT_STALE_TRY_MS = 1_000

// The machine went away: a tab still attached can't tell yet, its stream may only fail
// much later. It attaches again now, along with the desktop's own reconnecting.
watch(() => sessionCacheStore.lostAt[props.realm], () => {
  for (const tab of tabs.value) {
    const conn = tab.conn
    if (tab.closed || !tab.persistent || !conn) continue
    tab.conn = null
    conn.close()
    void reconnect(tab)
  }
})

// One reconnect try, given up after RECONNECT_TRY_MS, or once the machine is reached again
// by the desktop or another tab while it's still waiting.
async function reconnectTry(tab: TabState) {
  const abort = new AbortController()
  const started = Date.now()
  const timer = setTimeout(() => abort.abort(), RECONNECT_TRY_MS)
  const stop = watch(() => sessionCacheStore.reachedAt[props.realm], () => {
    if (Date.now() - started >= RECONNECT_STALE_TRY_MS) abort.abort()
  })
  try {
    return await connectTerminal(tab, { op: 'attach', session: tab.shellId, token: tab.token || undefined }, true, abort.signal)
  } finally {
    clearTimeout(timer)
    stop()
  }
}

// Attaches to the session again after its connection was lost, with what the terminal
// has seen: only the output missed meanwhile is restored. Over whatever transport the
// machine is reachable by now. Until it's attached, refused, signed out of, or the time
// for it runs out.
async function reconnect(tab: TabState, message = 'Connection lost; reconnecting…') {
  notice(tab, message)
  const deadline = Date.now() + RECONNECT_TIMEOUT_MS
  let wait = 250
  while (!tab.closed && tab.shellId) {
    if (!authStore.isAuthenticated) {
      notice(tab, 'Signed out.')
      return
    }
    // Quietly: each failed try would otherwise print its error.
    const result = await reconnectTry(tab)
    if (result !== 'unavailable' && !(result instanceof Error)) return
    if (Date.now() + wait > deadline) {
      setPending(tab, 'retry', 'Could not reconnect. Press Enter to try again.')
      return
    }
    // Or at once, if the desktop or another tab reaches the machine meanwhile.
    await new Promise<void>((resolve) => {
      const done = () => { stop(); clearTimeout(timer); resolve() }
      const stop = watch(() => sessionCacheStore.reachedAt[props.realm], done)
      const timer = setTimeout(done, wait)
    })
    wait = Math.min(wait * 2, RECONNECT_WAIT_MAX_MS)
  }
}

const FONT_FAMILY = "'JetBrains Mono', monospace"

// As in deskconn-terminal, a link opens with Ctrl (Cmd on macOS) held; by touch, with a tap.
function openLink(e: MouseEvent, uri: string) {
  if ((isMac ? e.metaKey : e.ctrlKey) || window.matchMedia('(hover: none)').matches) {
    window.open(uri, '_blank', 'noopener')
  }
}

async function initTab(tab: TabState) {
  // The terminal measures its cells as it opens, so the font has to be there. Without it, it's
  // the browser's monospace.
  await document.fonts.load(`${terminalSettings.fontSize}px 'JetBrains Mono'`).catch(() => {})
  const el = termElMap.get(tab.id)
  if (!el || tab.closed) return

  tab.term = new Terminal({
    // For the search addon's highlights.
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: 'block',
    convertEol: true,
    scrollback: terminalSettings.scrollback,
    fontFamily: FONT_FAMILY,
    fontSize: terminalSettings.fontSize,
    theme: xtermTheme.value,
    linkHandler: { activate: openLink },
    // The scrollbar's width.
    overviewRuler: { width: 6 },
  })

  tab.fitAddon = new FitAddon()
  tab.term.loadAddon(tab.fitAddon)
  // Makes http(s) URLs clickable; they open in a new browser tab.
  tab.term.loadAddon(new WebLinksAddon(openLink))
  tab.search = new SearchAddon()
  tab.term.loadAddon(tab.search)
  tab.term.open(el)
  tab.term.attachCustomKeyEventHandler((e) => {
    const action = terminalAction(e)
    if (!action) return true
    // Left to the browser, which fires its own copy and paste events; but Ctrl+Shift+C is its inspector.
    if (action === 'paste' || (action === 'copy' && isMac)) return false
    e.preventDefault()
    if (e.type === 'keydown') runAction(action)
    return false
  })
  const term = tab.term
  term.onRender(() => term.element?.classList.toggle('has-history', term.buffer.active.baseY > 0))
  tab.fitAddon.fit()
  tab.term.focus()

  try {
    tab.session = await sessionCacheStore.acquire(props.realm)
  } catch {
    tab.term.writeln('Connection failed.')
    return
  }

  if (!tab.session) {
    tab.term.writeln('Connection failed.')
    return
  }

  // The terminal site: it'd open over the routed session, which an outdated deskconnd doesn't check.
  if (props.single && await tab.session.refusesKey()) {
    if (!tab.closed) notice(tab, BACKEND_UPDATE_MESSAGE)
    return
  }
  if (tab.closed) return

  tab.term.onData((data) => handleTerminalInput(tab, data))
  tab.term.onScroll(() => selViewTick.value++)
  tab.term.onSelectionChange(() => {
    if (tab === activeTab.value && !tab.term?.hasSelection()) touchSel.value = null
  })
  tab.term.onTitleChange((title) => {
    if (tab.closed || !title) return
    tab.label = title
    tab.shellTitle = title
    tabs.value = [...tabs.value]
  })

  await startShell(tab)
}

// Attaches to the session shellId, if given, or starts a new one.
// after: the tab it goes after, and whose directory it starts in; last, and in the active tab's, if none.
async function addTab(shellId = '', after?: TabState) {
  const tab = createTabState(shellId ? '' : (after ?? activeTab.value)?.shellId ?? props.prevSession, shellId)
  const at = after ? tabs.value.indexOf(after) + 1 : tabs.value.length
  tabs.value = [...tabs.value.slice(0, at), tab, ...tabs.value.slice(at)]
  activeTabId.value = tab.id
  // initTab needs the new tab's .terminal-mount div (v-for'd below) to
  // already exist in the DOM before it can open the terminal into it.
  await nextTick()
  await initTab(tab)
}

async function switchTab(id: number) {
  if (activeTabId.value !== id) findOpen.value = false
  if (activeTabId.value === id) {
    activeTab.value?.term?.focus()
    return
  }
  activeTabId.value = id
  await nextTick()
  const tab = tabs.value.find(t => t.id === id)
  if (tab) {
    tab.fitAddon?.fit()
    tab.term?.focus()
  }
}

// end: false detaches from a persistent session instead of ending it.
function closeTab(id: number, end = true) {
  const idx = tabs.value.findIndex(t => t.id === id)
  if (idx === -1) return
  cleanupTab(tabs.value[idx]!, end)
  const remaining = tabs.value.filter(t => t.id !== id)
  tabs.value = remaining
  if (remaining.length === 0) {
    unlockPageScroll()
    emit('close')
    return
  }
  if (activeTabId.value === id) void switchTab(remaining[Math.min(idx, remaining.length - 1)]!.id)
}

function moveTab(from: number, to: number) {
  const next = moved(tabs.value, from, to)
  if (!next) return
  tabs.value = next
  void switchTab(next[to]!.id)
}

const tabMenu = ref<{ x: number; y: number; id: number } | null>(null)
const tabMenuItems = computed<TerminalMenuItem[]>(() => {
  const id = tabMenu.value?.id
  return [
    { label: 'New Tab Here', run: () => void addTab('', tabs.value.find((t) => t.id === id)) },
    { label: 'Close Tab', run: () => void requestCloseTab(id!) },
  ]
})

const findOpen = ref(false)
const findRef = ref<InstanceType<typeof TerminalFind> | null>(null)
const settingsOpen = ref(false)
const focusTerminal = () => activeTab.value?.term?.focus()

function openFind() {
  if (findOpen.value) findRef.value?.focus()
  else findOpen.value = true
}
function closeFind() {
  findOpen.value = false
  focusTerminal()
}
function closeSettings() {
  settingsOpen.value = false
  focusTerminal()
}
// The bar takes its room from the terminal.
watch(findOpen, () => handleResize(), { flush: 'post' })

watch([terminalSettings, xtermTheme, findOpen], () => {
  for (const { id, term } of tabs.value) {
    if (!term) continue
    term.options.fontSize = terminalSettings.fontSize
    term.options.scrollback = terminalSettings.scrollback
    // Find selects the match it's on, which would cover its highlight.
    term.options.theme = findOpen.value && id === activeTabId.value
      ? { ...xtermTheme.value, selectionBackground: terminalTheme.value.matchActive }
      : xtermTheme.value
  }
  handleResize()
})

function runAction(action: TerminalAction) {
  const tab = activeTab.value
  const term = tab?.term
  if (!term) return
  switch (action) {
    case 'copy': return void copySelection()
    case 'paste': return void pasteClipboard()
    case 'select-all': return term.selectAll()
    case 'find': return openFind()
    case 'settings': settingsOpen.value = true; return
    case 'larger': terminalSettings.fontSize = clampFontSize(terminalSettings.fontSize + 1); return
    case 'smaller': terminalSettings.fontSize = clampFontSize(terminalSettings.fontSize - 1); return
    case 'default-size': terminalSettings.fontSize = DEFAULT_FONT_SIZE; return
    // Forgets the scrollback and brings the prompt to the top; a full-screen program keeps its screen.
    case 'clear':
      if (term.buffer.active.type === 'normal') term.clear()
      return
    // And has the program draw itself again, as Ctrl+L does.
    case 'reset':
      term.reset()
      if (!tab.pending) tab.conn?.send(enc.encode('\x0c'))
  }
}

const BUSY_CHECK_TIMEOUT_MS = 3_000

// Mirrors GNOME Terminal: only warn when something other than the shell itself has the
// terminal (a running command, an ssh session, ...). Only persistent sessions can tell.
async function anyBusy(candidates: TabState[]): Promise<boolean> {
  const checked = candidates.filter((t) => t.persistent && t.shellId)
  const session = checked.find((t) => t.session)?.session
  if (!session) return false
  try {
    const ids = new Set(checked.map((t) => t.shellId))
    const sessions = await listTerminals(session, props.realm, AbortSignal.timeout(BUSY_CHECK_TIMEOUT_MS))
    return sessions.some((s) => s.busy && ids.has(s.id))
  } catch (err) {
    // Fails open (no warning) rather than blocking the close.
    console.warn('terminal: could not tell if busy, assuming not:', err)
    return false
  }
}

// Two ways a busy tab can need confirming: closing that one tab (middle
// click / its own × button), or closing the whole window (FloatingWindow's
// titlebar × — DesktopSessionHost awaits requestClose() before unmounting
// this component, which is what would otherwise kill `top` with no warning).
type PendingClose =
  | { kind: 'tab'; tab: TabState }
  | { kind: 'window'; resolve: (ok: boolean) => void }

const pendingClose = ref<PendingClose | null>(null)
const runningProcessMessage = 'It has a running process. Closing it may end that process.'
const closeConfirmTitle = computed(() => {
  const p = pendingClose.value
  if (!p) return ''
  return p.kind === 'tab' ? `Close "${p.tab.label}"?` : 'Close this terminal window?'
})

async function requestCloseTab(id: number) {
  const tab = tabs.value.find(t => t.id === id)
  if (!tab) return
  if (await anyBusy([tab])) {
    pendingClose.value = { kind: 'tab', tab }
    return
  }
  closeTab(id)
}

// Called by DesktopSessionHost before it unmounts this window. Closing the window ends its
// sessions; it going away otherwise (see onUnmounted) only detaches from them.
let closing = false
async function requestClose(confirm?: CloseConfirm): Promise<boolean> {
  closing = !(await anyBusy(tabs.value))
    || await (confirm
      ? confirm('Close this terminal window?', runningProcessMessage)
      : new Promise<boolean>((resolve) => { pendingClose.value = { kind: 'window', resolve } }))
  return closing
}

// The caller's sessions nothing is attached to, such as detached tabs, each in a new tab.
async function attachDetached() {
  try {
    const session = await sessionCacheStore.acquire(props.realm)
    if (!session) return
    const open = new Set(tabs.value.map((t) => t.shellId))
    const sessions = (await listTerminals(session, props.realm)).filter((s) => !s.attached && !open.has(s.id))
    for (const s of sessions) await addTab(s.id)
  } catch (err) {
    console.warn('terminal: could not list sessions:', err)
  }
}

const commands = computed<Command[]>(() => [
  { id: 'new-tab', label: 'New tab', icon: 'bi-plus-lg', run: () => void addTab('', activeTab.value ?? undefined) },
  { id: 'attach-detached', label: 'Reopen detached shells', icon: 'bi-terminal-plus', run: () => void attachDetached() },
  ...(activeTab.value ? [
    { id: 'close-tab', label: 'Close tab', icon: 'bi-x-lg', run: () => void requestCloseTab(activeTab.value!.id) },
    ...(activeTab.value.persistent && activeTab.value.shellId ? [
      { id: 'detach-tab', label: 'Detach tab (keep its shell running)', icon: 'bi-box-arrow-up-right', run: () => closeTab(activeTab.value!.id, false) },
    ] : []),
    { id: 'copy', label: 'Copy selection', icon: 'bi-clipboard', keys: isMac ? ['⌘', 'C'] : ['Ctrl', 'Shift', 'C'], run: () => void copySelection() },
    { id: 'paste', label: 'Paste', icon: 'bi-clipboard-check', keys: isMac ? ['⌘', 'V'] : ['Ctrl', 'Shift', 'V'], run: () => void pasteClipboard() },
    { id: 'find', label: 'Find in terminal', icon: 'bi-search', run: openFind },
    { id: 'clear', label: 'Clear terminal', icon: 'bi-eraser', run: () => runAction('clear') },
    { id: 'reset', label: 'Reset terminal', icon: 'bi-arrow-counterclockwise', run: () => runAction('reset') },
    { id: 'settings', label: 'Terminal settings', icon: 'bi-gear', run: () => runAction('settings') },
  ] : []),
  ...tabs.value.slice(0, 9).map((t, i) => ({
    id: `tab:${t.id}`, label: `Go to tab: ${t.label}`, icon: 'bi-terminal', keys: [isMac ? '⌥' : 'Alt', String(i + 1)],
    run: () => void switchTab(t.id),
  })),
].map((c) => ({ group: '', ...c })))

defineExpose({ requestClose, commands, runAction, focus: focusTerminal })

function confirmPendingClose() {
  const p = pendingClose.value
  pendingClose.value = null
  if (!p) return
  if (p.kind === 'tab') closeTab(p.tab.id)
  else p.resolve(true)
}

function cancelPendingClose() {
  const p = pendingClose.value
  pendingClose.value = null
  if (p?.kind === 'window') p.resolve(false)
}

const updateKeybarPosition = () => {
  requestAnimationFrame(() => {
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight
    const panelTop = panelRef.value?.getBoundingClientRect().top ?? 0
    panelViewportHeight.value = Math.max(0, viewportHeight - Math.max(panelTop, 0))
    keybarHeight.value = keybarRef.value?.offsetHeight ?? keybarHeight.value
  })
}

const observePanelSize = () => {
  if (!panelRef.value || typeof ResizeObserver === 'undefined') return

  panelResizeObserver?.disconnect()
  panelResizeObserver = new ResizeObserver(() => {
    if (activeTab.value) handleResizeTab(activeTab.value)
  })
  panelResizeObserver.observe(panelRef.value)
}

const observeKeybarHeight = () => {
  keybarHeight.value = keybarRef.value?.offsetHeight ?? 0

  if (!keybarRef.value || typeof ResizeObserver === 'undefined') return

  keybarResizeObserver?.disconnect()
  keybarResizeObserver = new ResizeObserver(() => {
    keybarHeight.value = keybarRef.value?.offsetHeight ?? 0
  })
  keybarResizeObserver.observe(keybarRef.value)
}

const arrowKeys = {
  up: '\x1b[A',
  left: '\x1b[D',
  down: '\x1b[B',
  right: '\x1b[C',
}

const triggerHapticFeedback = () => {
  navigator.vibrate?.(12)
}

const setKeyPressed = (label: string, pressed: boolean) => {
  const next = new Set(pressedKeys.value)
  if (pressed) {
    next.add(label)
  } else {
    next.delete(label)
  }
  pressedKeys.value = [...next]
}

const isKeyPressed = (label: string) => pressedKeys.value.includes(label)

const lockPageScroll = () => {
  previousBodyOverflow = document.body.style.overflow
  previousHtmlOverflow = document.documentElement.style.overflow
  previousBodyOverscrollBehavior = document.body.style.overscrollBehavior
  previousHtmlOverscrollBehavior = document.documentElement.style.overscrollBehavior

  document.body.style.overflow = 'hidden'
  document.documentElement.style.overflow = 'hidden'
  document.body.style.overscrollBehavior = 'none'
  document.documentElement.style.overscrollBehavior = 'none'
}

const unlockPageScroll = () => {
  document.body.style.overflow = previousBodyOverflow
  document.documentElement.style.overflow = previousHtmlOverflow
  document.body.style.overscrollBehavior = previousBodyOverscrollBehavior
  document.documentElement.style.overscrollBehavior = previousHtmlOverscrollBehavior
}

async function copySelection() {
  const text = activeTab.value?.term?.getSelection()
  if (text) await navigator.clipboard.writeText(text)
}

async function pasteClipboard() {
  const term = activeTab.value?.term
  if (!term) return
  const text = await navigator.clipboard.readText().catch(() => '')
  if (text) term.paste(text)
  term.focus()
}

const contextMenu = ref<{ x: number; y: number; canCopy: boolean; touch?: boolean } | null>(null)

// The desktop suppresses the browser's context menu, so offer our own.
function openContextMenu(e: MouseEvent) {
  if ((e as PointerEvent).pointerType === 'touch') {
    // Android/ChromeOS report a long-press as a contextmenu, and may cancel
    // the touch before our own timer fires — so treat it as the long-press.
    const term = activeTab.value?.term
    if (!term) return
    clearTimeout(longPressTimer)
    beginTouchSelection(term, e.clientX, e.clientY)
    showTouchToolbar(term, { x: e.clientX, y: e.clientY })
    // Touch already ended: no touchend will come to reset the anchor.
    if (!touchStartPoint) selectAnchor = null
    return
  }
  const term = activeTab.value?.term
  // A program that takes the mouse gets its right clicks too; Shift keeps them here.
  if (term && term.modes.mouseTrackingMode !== 'none' && !e.shiftKey) return
  contextMenu.value = { x: e.clientX, y: e.clientY, canCopy: !!term?.hasSelection() }
}

const contextMenuItems = computed<(TerminalMenuItem | null)[]>(() => {
  const menu = contextMenu.value
  if (!menu) return []
  if (menu.touch) {
    const touchItem = (label: string, action: () => Promise<void>, disabled = false) => ({
      label, disabled, run: () => void action().finally(() => { clearTouchSelection(); focusTerminal() }),
    })
    return [touchItem('Copy', copySelection, !menu.canCopy), touchItem('Paste', pasteClipboard)]
  }
  const item = (label: string, action: keyof typeof KEY_LABELS & TerminalAction, disabled = false) => ({
    label, disabled, keys: KEY_LABELS[action], run: () => runAction(action),
  })
  return [
    item('Copy', 'copy', !menu.canCopy), item('Paste', 'paste'), item('Find…', 'find'), item('Select All', 'select-all'),
    null, item('Clear', 'clear'), item('Reset', 'reset'),
    null, item('Settings…', 'settings'),
  ]
})

function closeContextMenu(picked = false) {
  if (contextMenu.value?.touch && !picked) clearTouchSelection()
  contextMenu.value = null
}

// Linear buffer offset (row * cols + col) of the cell under a viewport point.
function cellOffsetAt(term: Terminal, x: number, y: number) {
  const rect = term.element!.querySelector('.xterm-screen')!.getBoundingClientRect()
  const col = Math.min(term.cols - 1, Math.max(0, Math.floor(((x - rect.left) / rect.width) * term.cols)))
  const row = Math.min(term.rows - 1, Math.max(0, Math.floor(((y - rect.top) / rect.height) * term.rows)))
  return (row + term.buffer.active.viewportY) * term.cols + col
}

// Offsets of the non-blank run around `offset` on its line (Termux-style word pick).
function wordAt(term: Terminal, offset: number) {
  const row = Math.floor(offset / term.cols)
  const line = term.buffer.active.getLine(row)?.translateToString(false) ?? ''
  let start = offset % term.cols
  let end = start
  if (!line[start]?.trim()) return { start: offset, end: offset }
  while (start > 0 && line[start - 1]?.trim()) start--
  while (end < term.cols - 1 && line[end + 1]?.trim()) end++
  return { start: row * term.cols + start, end: row * term.cols + end }
}

// Touch selection as inclusive buffer offsets; drives the drag handles.
const touchSel = ref<{ start: number; end: number } | null>(null)
const selViewTick = ref(0) // bumped on scroll so the handles follow the text

function applyTouchSelection(term: Terminal, a: number, b: number) {
  const start = Math.min(a, b)
  const end = Math.max(a, b)
  touchSel.value = { start, end }
  term.select(start % term.cols, Math.floor(start / term.cols), end - start + 1)
}

function clearTouchSelection() {
  touchSel.value = null
  activeTab.value?.term?.clearSelection()
}

// Viewport box of a buffer cell, or null when it's scrolled out of view.
function cellBox(term: Terminal, offset: number) {
  const rect = term.element!.querySelector('.xterm-screen')!.getBoundingClientRect()
  const w = rect.width / term.cols
  const h = rect.height / term.rows
  const row = Math.floor(offset / term.cols) - term.buffer.active.viewportY
  if (row < 0 || row >= term.rows) return null
  const left = rect.left + (offset % term.cols) * w
  const top = rect.top + row * h
  return { left, top, right: left + w, bottom: top + h }
}

const selHandles = computed(() => {
  void selViewTick.value
  const term = activeTab.value?.term
  const sel = touchSel.value
  if (!term || !sel) return null
  return { start: cellBox(term, sel.start), end: cellBox(term, sel.end) }
})

// Toolbar sits above the selection, or below its handles when there's no room above.
function showTouchToolbar(term: Terminal, fallback: { x: number; y: number }) {
  const sel = touchSel.value
  const a = sel && cellBox(term, sel.start)
  const b = sel && cellBox(term, sel.end)
  const top = a?.top ?? fallback.y - 16
  const bottom = b?.bottom ?? fallback.y + 16
  const x = a?.left ?? fallback.x
  contextMenu.value = {
    x: Math.max(8, Math.min(x - 20, window.innerWidth - 180)),
    y: top - 56 >= 8 ? top - 56 : bottom + 34,
    canCopy: !!sel,
    touch: true,
  }
}

function onHandleDown(which: 'start' | 'end', e: PointerEvent) {
  const term = activeTab.value?.term
  const sel = touchSel.value
  const box = term && sel && cellBox(term, sel[which])
  if (!box) return
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  // Keep the finger's offset from the cell so the text under it stays visible.
  handleDrag = {
    which,
    dx: e.clientX - (box.left + box.right) / 2,
    dy: e.clientY - (box.top + box.bottom) / 2,
  }
  contextMenu.value = null
}

function onHandleMove(e: PointerEvent) {
  const term = activeTab.value?.term
  const sel = touchSel.value
  if (!handleDrag || !term || !sel) return
  const cur = cellOffsetAt(term, e.clientX - handleDrag.dx, e.clientY - handleDrag.dy)
  const fixed = handleDrag.which === 'start' ? sel.end : sel.start
  if (cur !== fixed) handleDrag.which = cur < fixed ? 'start' : 'end'
  applyTouchSelection(term, cur, fixed)
}

function onHandleUp(e: PointerEvent) {
  const term = activeTab.value?.term
  if (!handleDrag || !term) return
  handleDrag = null
  showTouchToolbar(term, { x: e.clientX, y: e.clientY })
}

const clearTerminalTouchScroll = (event?: TouchEvent) => {
  clearTimeout(longPressTimer)
  const term = activeTab.value?.term
  const touch = event?.changedTouches.item(0)
  if (selectAnchor !== null && term && touch) {
    showTouchToolbar(term, { x: touch.clientX, y: touch.clientY })
  } else if (touchStartPoint) {
    // A plain tap (no drag, no long-press) clears any existing selection.
    clearTouchSelection()
  }
  touchScrollLastY = null
  touchStartPoint = null
  selectAnchor = null
}

function beginTouchSelection(term: Terminal, x: number, y: number) {
  if (selectAnchor !== null) return
  const word = wordAt(term, cellOffsetAt(term, x, y))
  selectAnchor = word
  applyTouchSelection(term, word.start, word.end)
  // Nothing under the finger: leave only Paste on offer.
  if (!term.getSelection().trim()) clearTouchSelection()
  triggerHapticFeedback()
}

// Long-press selects the word under the finger; dragging before lifting extends it.
const handleTerminalTouchStart = (event: TouchEvent) => {
  if (event.touches.length !== 1) return
  const touch = event.touches.item(0)
  if (!touch) return
  const { clientX: x, clientY: y } = touch
  touchStartPoint = { x, y }
  touchScrollLastY = y
  selectAnchor = null
  clearTimeout(longPressTimer)
  // Fallback for browsers that send no contextmenu on long-press (iOS Safari).
  longPressTimer = setTimeout(() => {
    const term = activeTab.value?.term
    if (term) beginTouchSelection(term, x, y)
  }, 450)
}

const handleTerminalTouchMove = (event: TouchEvent) => {
  const touch = event.touches.item(0)
  if (event.touches.length !== 1 || !touch) return

  const term = activeTab.value?.term
  if (selectAnchor !== null && term) {
    event.preventDefault()
    event.stopPropagation()
    const cur = cellOffsetAt(term, touch.clientX, touch.clientY)
    applyTouchSelection(term, Math.min(selectAnchor.start, cur), Math.max(selectAnchor.end, cur))
    return
  }
  if (touchStartPoint && Math.hypot(touch.clientX - touchStartPoint.x, touch.clientY - touchStartPoint.y) > 8) {
    clearTimeout(longPressTimer)
    touchStartPoint = null
  }

  if (!isMobile.value || touchScrollLastY === null) return

  const nextY = touch.clientY
  const deltaY = nextY - touchScrollLastY
  if (Math.abs(deltaY) < 4) return

  event.preventDefault()
  activeTab.value?.term?.scrollLines(Math.round(-deltaY / 16))
  touchScrollLastY = nextY
}

const pressMobileKey = (seq: string, label: string) => {
  setKeyPressed(label, true)
  triggerHapticFeedback()
  if (label === 'CTRL') {
    ctrlActive.value = !ctrlActive.value
    return
  }
  const tab = activeTab.value
  if (tab) handleTerminalInput(tab, seq)
  tab?.term?.focus()
}

const releaseMobileKey = (label: string) => {
  setKeyPressed(label, false)
}

function handleTabShortcut(e: KeyboardEvent) {
  if (props.single) return
  const action = tabAction(e)
  if (!action || action === 'group') return
  if ('show' in action) {
    const tab = tabs.value[action.show]
    if (!tab) return
    void switchTab(tab.id)
  } else {
    // Only from this window's terminal: elsewhere these keys select words.
    const target = e.target as Element
    if (!target.closest('.xterm') || !panelRef.value?.contains(target)) return
    const from = tabs.value.findIndex((t) => t.id === activeTabId.value)
    moveTab(from, from + action.move)
  }
  e.preventDefault()
  e.stopPropagation()
}

onMounted(async () => {
  if (isMobile.value) {
    lockPageScroll()
  }

  window.addEventListener('keydown', handleTabShortcut, true)
  window.addEventListener('resize', handleResize)
  window.visualViewport?.addEventListener('resize', updateKeybarPosition)
  window.visualViewport?.addEventListener('scroll', updateKeybarPosition)
  await nextTick()
  observeKeybarHeight()
  observePanelSize()
  updateKeybarPosition()

  for (let i = 0; i < Math.max(1, props.initialTabs ?? 1); i++) await addTab(props.initialSessions?.[i] ?? '')
  const active = tabs.value[props.initialActiveTab ?? -1]
  if (active) await switchTab(active.id)
  tabsRestored = true
  saveTabs()
})

// Not while the saved tabs are still being reopened, which would save over them. Only
// persistent sessions are saved: a plain shell is gone with this page.
let tabsRestored = false
function saveTabs() {
  const count = tabs.value.length
  if (!tabsRestored || !count) return
  emit('update-props', {
    initialTabs: count,
    initialActiveTab: tabs.value.findIndex((t) => t.id === activeTabId.value),
    initialSessions: tabs.value.map((t) => (t.persistent ? t.shellId : '')),
  })
}
watch([() => tabs.value.map((t) => (t.persistent ? t.shellId : '')).join(), activeTabId], saveTabs)

onUnmounted(() => {
  window.removeEventListener('keydown', handleTabShortcut, true)
  window.removeEventListener('resize', handleResize)
  window.visualViewport?.removeEventListener('resize', updateKeybarPosition)
  window.visualViewport?.removeEventListener('scroll', updateKeybarPosition)
  keybarResizeObserver?.disconnect()
  keybarResizeObserver = null
  panelResizeObserver?.disconnect()
  panelResizeObserver = null
  clearTerminalTouchScroll()
  unlockPageScroll()
  for (const tab of tabs.value) cleanupTab(tab, closing)
})

watch([terminalInsetBottom, panelViewportHeight], () => {
  requestAnimationFrame(() => {
    handleResize()
  })
})

// Window focus doesn't move DOM focus, so refocus xterm ourselves.
watch(() => props.focused, (focused) => {
  if (focused) activeTab.value?.term?.focus()
}, { flush: 'post' })
</script>

<template>
  <div ref="panelRef" class="terminal-panel" :style="terminalPanelStyle">
    <Teleport v-if="!single" :to="toolbarTarget ?? 'body'" :disabled="!toolbarTarget">
      <TabStrip
        class="tab-bar-bleed"
        :tabs="stripTabs"
        :active-id="activeTabId"
        :style="terminalCssVars"
        terminal
        new-tab-title="New Tab"
        @switch="switchTab"
        @close="requestCloseTab"
        @add="addTab('', activeTab ?? undefined)"
        @move="moveTab"
        @tab-menu="(id, e) => (tabMenu = { id, x: e.clientX, y: e.clientY })"
      />
    </Teleport>
    <TerminalMenu v-if="tabMenu" :x="tabMenu.x" :y="tabMenu.y" :items="tabMenuItems" @close="tabMenu = null" />

    <TerminalFind
      v-if="findOpen && activeTab?.term && activeTab.search"
      ref="findRef"
      :term="activeTab.term"
      :search="activeTab.search"
      @close="closeFind"
    />

    <div
      v-for="tab in tabs"
      :key="tab.id"
      v-show="tab.id === activeTabId"
      class="terminal-body"
      @touchstart.capture="handleTerminalTouchStart"
      @touchmove.capture="handleTerminalTouchMove"
      @touchend="clearTerminalTouchScroll"
      @touchcancel="clearTerminalTouchScroll"
      @contextmenu.prevent="openContextMenu"
    >
      <div :ref="(el) => registerTermEl(tab.id, el)" class="terminal-mount"></div>
    </div>

    <Teleport to="body">
      <div
        v-if="selHandles?.start"
        class="sel-handle sel-handle--start"
        :style="{ left: selHandles.start.left - 22 + 'px', top: selHandles.start.bottom + 'px' }"
        @pointerdown.prevent="onHandleDown('start', $event)"
        @pointermove="onHandleMove"
        @pointerup="onHandleUp"
        @pointercancel="onHandleUp"
      ></div>
      <div
        v-if="selHandles?.end"
        class="sel-handle sel-handle--end"
        :style="{ left: selHandles.end.right + 'px', top: selHandles.end.bottom + 'px' }"
        @pointerdown.prevent="onHandleDown('end', $event)"
        @pointermove="onHandleMove"
        @pointerup="onHandleUp"
        @pointercancel="onHandleUp"
      ></div>
    </Teleport>
    <TerminalMenu
      v-if="contextMenu"
      :key="`${contextMenu.x},${contextMenu.y}`"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :items="contextMenuItems"
      :row="contextMenu.touch"
      @close="closeContextMenu"
    />
    <TerminalSettings v-if="settingsOpen" @close="closeSettings" />

    <div
      v-if="isMobile"
      class="terminal-keybar-spacer"
      :style="{ height: terminalInsetBottom + 'px' }"
      aria-hidden="true"
    ></div>
    <div ref="keybarRef" v-if="isMobile" class="mobile-keybar">
      <div class="keybar-grid">
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('ESC') }"
          @pointerdown.prevent="pressMobileKey('\x1b', 'ESC')"
          @pointerup.prevent="releaseMobileKey('ESC')"
          @pointercancel="releaseMobileKey('ESC')"
          @pointerleave="releaseMobileKey('ESC')"
        >ESC</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('TAB') }"
          @pointerdown.prevent="pressMobileKey('\t', 'TAB')"
          @pointerup.prevent="releaseMobileKey('TAB')"
          @pointercancel="releaseMobileKey('TAB')"
          @pointerleave="releaseMobileKey('TAB')"
        >TAB</button>
        <button
          class="mobile-key"
          :class="{ 'ctrl-active': ctrlActive, 'is-pressed': isKeyPressed('CTRL') }"
          @pointerdown.prevent="pressMobileKey('', 'CTRL')"
          @pointerup.prevent="releaseMobileKey('CTRL')"
          @pointercancel="releaseMobileKey('CTRL')"
          @pointerleave="releaseMobileKey('CTRL')"
        >CTRL</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('-') }"
          @pointerdown.prevent="pressMobileKey('-', '-')"
          @pointerup.prevent="releaseMobileKey('-')"
          @pointercancel="releaseMobileKey('-')"
          @pointerleave="releaseMobileKey('-')"
        >-</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('↑') }"
          @pointerdown.prevent="pressMobileKey(arrowKeys.up, '↑')"
          @pointerup.prevent="releaseMobileKey('↑')"
          @pointercancel="releaseMobileKey('↑')"
          @pointerleave="releaseMobileKey('↑')"
        >↑</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('DEL') }"
          @pointerdown.prevent="pressMobileKey('\x1b[3~', 'DEL')"
          @pointerup.prevent="releaseMobileKey('DEL')"
          @pointercancel="releaseMobileKey('DEL')"
          @pointerleave="releaseMobileKey('DEL')"
        >DEL</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('HOME') }"
          @pointerdown.prevent="pressMobileKey('\x1b[H', 'HOME')"
          @pointerup.prevent="releaseMobileKey('HOME')"
          @pointercancel="releaseMobileKey('HOME')"
          @pointerleave="releaseMobileKey('HOME')"
        >HOME</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('END') }"
          @pointerdown.prevent="pressMobileKey('\x1b[F', 'END')"
          @pointerup.prevent="releaseMobileKey('END')"
          @pointercancel="releaseMobileKey('END')"
          @pointerleave="releaseMobileKey('END')"
        >END</button>

        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('^C') }"
          @pointerdown.prevent="pressMobileKey('\x03', '^C')"
          @pointerup.prevent="releaseMobileKey('^C')"
          @pointercancel="releaseMobileKey('^C')"
          @pointerleave="releaseMobileKey('^C')"
        >^C</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('^D') }"
          @pointerdown.prevent="pressMobileKey('\x04', '^D')"
          @pointerup.prevent="releaseMobileKey('^D')"
          @pointercancel="releaseMobileKey('^D')"
          @pointerleave="releaseMobileKey('^D')"
        >^D</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('/') }"
          @pointerdown.prevent="pressMobileKey('/', '/')"
          @pointerup.prevent="releaseMobileKey('/')"
          @pointercancel="releaseMobileKey('/')"
          @pointerleave="releaseMobileKey('/')"
        >/</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('←') }"
          @pointerdown.prevent="pressMobileKey(arrowKeys.left, '←')"
          @pointerup.prevent="releaseMobileKey('←')"
          @pointercancel="releaseMobileKey('←')"
          @pointerleave="releaseMobileKey('←')"
        >←</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('↓') }"
          @pointerdown.prevent="pressMobileKey(arrowKeys.down, '↓')"
          @pointerup.prevent="releaseMobileKey('↓')"
          @pointercancel="releaseMobileKey('↓')"
          @pointerleave="releaseMobileKey('↓')"
        >↓</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('→') }"
          @pointerdown.prevent="pressMobileKey(arrowKeys.right, '→')"
          @pointerup.prevent="releaseMobileKey('→')"
          @pointercancel="releaseMobileKey('→')"
          @pointerleave="releaseMobileKey('→')"
        >→</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('PgUp') }"
          @pointerdown.prevent="pressMobileKey('\x1b[5~', 'PgUp')"
          @pointerup.prevent="releaseMobileKey('PgUp')"
          @pointercancel="releaseMobileKey('PgUp')"
          @pointerleave="releaseMobileKey('PgUp')"
        >PgUp</button>
        <button
          class="mobile-key"
          :class="{ 'is-pressed': isKeyPressed('PgDn') }"
          @pointerdown.prevent="pressMobileKey('\x1b[6~', 'PgDn')"
          @pointerup.prevent="releaseMobileKey('PgDn')"
          @pointercancel="releaseMobileKey('PgDn')"
          @pointerleave="releaseMobileKey('PgDn')"
        >PgDn</button>
      </div>
    </div>

    <ConfirmDialog
      :open="!!pendingClose"
      :title="closeConfirmTitle"
      :message="runningProcessMessage"
      confirm-label="Close"
      @confirm="confirmPendingClose"
      @cancel="cancelPendingClose"
    />
  </div>
</template>

<style scoped>
.terminal-panel {
  width: 100%;
  height: 100%;
  background: var(--term-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
  min-height: 0;
  overscroll-behavior: contain;
}

/* Starts where the terminal's text does, rather than at the titlebar's own padding. */
.tab-bar-bleed {
  margin-left: -0.35rem;
}

.terminal-body {
  flex: 1;
  min-height: 0;
  /* The scrollbar is in the room on the right. */
  padding: 4px 1px 0 8px;
  overflow: hidden;
  background: var(--term-bg);
  overscroll-behavior: contain;
  touch-action: none;
}

.sel-handle {
  position: fixed;
  z-index: 10000;
  width: 22px;
  height: 22px;
  background: var(--theme-accent);
  border-radius: 50%;
  touch-action: none;
}

.sel-handle--start { border-top-right-radius: 0; }
.sel-handle--end { border-top-left-radius: 0; }

.terminal-keybar-spacer {
  flex-shrink: 0;
}

.mobile-keybar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  background: #252525;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  z-index: 100;
}

.keybar-grid {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 3px;
  padding: 4px 4px 6px;
}

.mobile-key {
  width: 100%;
  min-width: 0;
  min-height: 34px;
  background: #3a3a3a;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-bottom: 2px solid rgba(0, 0, 0, 0.4);
  color: #cbd5e1;
  font-size: 0.65rem;
  font-family: monospace;
  padding: 8px 4px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  -webkit-user-select: none;
  text-align: center;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  text-overflow: ellipsis;
  touch-action: manipulation;
  transition:
    background 0.1s,
    border-color 0.1s,
    border-bottom-color 0.1s,
    box-shadow 0.1s,
    transform 0.1s;
}

.mobile-key.is-pressed,
.mobile-key:active {
  background: #565656;
  border-bottom-color: rgba(0, 0, 0, 0.18);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.35);
  transform: translateY(1px);
}

.mobile-key.ctrl-active {
  background: var(--theme-accent);
  border-color: var(--theme-accent-light);
  color: #fff;
}

.mobile-key.ctrl-active.is-pressed,
.mobile-key.ctrl-active:active {
  background: #1e40af;
}

.terminal-mount {
  width: 100%;
  height: 100%;
}

.terminal-body :deep(.xterm) {
  height: 100%;
}

.terminal-body :deep(.xterm-viewport) {
  background: var(--term-bg) !important;
  overflow-y: auto !important;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

/* Always shown while there's history, rather than fading out. */
.terminal-body :deep(.has-history .xterm-scrollable-element > .scrollbar.vertical) {
  opacity: 1;
  /* Over Bootstrap's .invisible, which xterm's class for it happens to be. */
  visibility: visible !important;
  /* Over the screen, as xterm has it only while it's shown. */
  z-index: 11;
  pointer-events: auto;
}

.terminal-body :deep(.xterm-scrollable-element > .scrollbar > .slider) {
  border-radius: 3px;
}

/* Where Find's matches are, which would be drawn over the scrollbar. */
.terminal-body :deep(.xterm-decoration-overview-ruler) {
  display: none !important;
}
</style>
