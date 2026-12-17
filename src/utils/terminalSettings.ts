import { computed, reactive, watch } from 'vue'
import type { ITheme } from '@xterm/xterm'

// The terminal's settings and themes, the same as deskconn-terminal's (settings.rs, theme.rs).
// Kept in this browser, and shared by its terminals.

interface TerminalTheme {
  label: string
  background: string
  foreground: string
  /** The 16 ANSI colors: normal, then bright. */
  ansi: string[]
  selection: string
  /** Find's matches: its amber over the background, as the search addon takes no opacity. */
  match: string
  matchActive: string
}

export const TERMINAL_THEMES = {
  default: {
    label: 'Default',
    background: '#1e1e1e',
    foreground: '#d4d4d4',
    ansi: [
      '#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
      '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff',
    ],
    selection: '#5c9bd64d',
    match: '#624c15',
    matchActive: '#b0820a',
  },
  // Ubuntu 26.04's terminal: white on aubergine.
  ubuntu: {
    label: 'Ubuntu',
    background: '#300a24',
    foreground: '#ffffff',
    ansi: [
      '#1b1b1b', '#cc1a12', '#4e9a06', '#c4a000', '#3667a6', '#7f5985', '#06989a', '#d5d5d5',
      '#838383', '#f93632', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec',
    ],
    selection: '#ffffff40',
    match: '#6e3e19',
    matchActive: '#b77b0d',
  },
} satisfies Record<string, TerminalTheme>

export type TerminalThemeName = keyof typeof TERMINAL_THEMES

export interface TerminalSettings {
  fontSize: number
  scrollback: number
  theme: TerminalThemeName
}

export const DEFAULT_FONT_SIZE = 14
export const FONT_SIZES = { min: 8, max: 40 }
export const MAX_SCROLLBACK = 1_000_000

export const clampFontSize = (size: number) => Math.min(FONT_SIZES.max, Math.max(FONT_SIZES.min, size))

/** The settings saved as json; the default for each that's missing or makes no sense. */
export function parseSettings(json: string | null): TerminalSettings {
  let saved: Partial<Record<keyof TerminalSettings, unknown>> = {}
  try {
    saved = JSON.parse(json ?? '') ?? {}
  } catch {
    // None saved, or damaged.
  }
  const { fontSize, scrollback, theme } = saved
  return {
    fontSize: typeof fontSize === 'number' ? clampFontSize(fontSize) : DEFAULT_FONT_SIZE,
    scrollback:
      Number.isInteger(scrollback) && (scrollback as number) >= 0
        ? Math.min(scrollback as number, MAX_SCROLLBACK)
        : 10_000,
    theme: Object.hasOwn(TERMINAL_THEMES, String(theme)) ? (theme as TerminalThemeName) : 'default',
  }
}

const KEY = 'setting_terminal'
export const terminalSettings = reactive(parseSettings(localStorage.getItem(KEY)))
watch(terminalSettings, (settings) => localStorage.setItem(KEY, JSON.stringify(settings)))

export const terminalTheme = computed<TerminalTheme>(() => TERMINAL_THEMES[terminalSettings.theme])

export const xtermTheme = computed<ITheme>(() => {
  const t = terminalTheme.value
  const [black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = t.ansi
  return {
    background: t.background,
    foreground: t.foreground,
    cursor: t.foreground,
    cursorAccent: t.background,
    selectionBackground: t.selection,
    scrollbarSliderBackground: '#ffffff33',
    scrollbarSliderHoverBackground: '#ffffff59',
    scrollbarSliderActiveBackground: '#ffffff80',
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite,
  }
})

/**
 * The theme for the CSS of what's around the terminal: set as the style of an ancestor. All of it
 * is tinted from the terminal's own two colors, so that the two read as one surface.
 */
export const terminalCssVars = computed(() => {
  const { background, foreground } = terminalTheme.value
  const mix = (percent: number, over = background) => `color-mix(in srgb, ${foreground} ${percent}%, ${over})`
  return {
    '--term-bg': background,
    '--term-fg': foreground,
    '--term-muted': mix(62),
    '--term-popup': mix(6),
    '--term-border': mix(13),
    '--term-hover': mix(7, 'transparent'),
    '--term-active': mix(13, 'transparent'),
  }
})

/** The same for the window a terminal is in: see FloatingWindow's title bar. */
export const terminalWindowVars = computed(() => ({
  '--fwin-dark-bar': terminalCssVars.value['--term-bg'],
  '--fwin-dark-btn': terminalCssVars.value['--term-active'],
  '--fwin-dark-btn-hover': `color-mix(in srgb, ${terminalTheme.value.foreground} 24%, transparent)`,
}))
