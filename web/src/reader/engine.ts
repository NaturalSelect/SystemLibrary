export type Position = { locator: string; fraction: number; chapter: string; label: string }
export type Entry = { label: string; target: string; depth: number }
export type Selection = { locator: string; quote: string }
export type MarkStyle = 'highlight' | 'underline' | 'strike' | 'wave' | 'ink'
export type Highlight = Selection & { color: string; style?: MarkStyle }
export type Preferences = {
  theme: 'paper' | 'light' | 'sage' | 'night' | 'system' | 'custom'
  paper: string
  ink: string
  texture: 'none' | 'lines' | 'dots'
  font: 'serif' | 'sans-serif' | 'monospace' | 'custom'
  family: string
  size: number
  spacing: number
  width: number
  gap: number
  margin: number
  paragraph: number
  indent: number
  letter: number
  align: 'start' | 'justify'
  vertical: boolean
  rtl: boolean
  volumeKeys: boolean
  animated: boolean
  css: string
  scroll: boolean
  zoom: number
  pdfReflow: boolean
  spread: boolean
  rotation: number
  crop: number
  columns: number
  speed: number
  voice: string
}
export function readingFont({ font, family }: Preferences) {
  if (font === 'custom' && family) return `"${CSS.escape(family)}", "Noto Sans SC Variable", serif`
  if (font === 'serif') return 'Georgia, "Songti SC", "Noto Serif CJK SC", "Noto Sans SC Variable", serif'
  if (font === 'monospace') return 'monospace, "Noto Sans SC Variable"'
  return 'system-ui, "Noto Sans SC Variable", sans-serif'
}

export function canSwipe(doc: Document) {
  return (window.visualViewport?.scale ?? 1) <= 1 && doc.getSelection()?.isCollapsed
}

export function finishSwipe(event: TouchEvent, dx: number, dy: number) {
  // NOTE: Browsers can synthesize a tap even after a short drag.
  if (event.cancelable && Math.hypot(dx, dy) >= 10) event.preventDefault()
  if (Math.abs(dx) < Math.max(20, Math.abs(dy) * 1.2)) return
  return dx < 0 ? 'right' : 'left'
}

export type Events = {
  move: (position: Position) => void
  select: (selection: Selection | null) => void
  tap: (side: 'left' | 'center' | 'right') => void
  error: (message: string) => void
}
export interface Engine {
  toc: Entry[]
  readonly navigating?: boolean
  currentEntry: () => Entry | undefined
  clearSelection: () => void
  flushScroll: () => void
  open: (locator: string, fraction?: number) => Promise<void>
  go: (target: string | number, fraction?: number) => void
  turn: (delta: -1 | 1, unit?: 'screen' | 'page') => void
  configure: (prefs: Preferences) => void
  search: (query: string, signal: AbortSignal) => AsyncGenerator<Entry>
  highlight: (marks: Highlight[]) => void
  text: () => string
  scrollBy?: (pixels: number) => boolean
  pages?: () => { current: number; count: number }
  pageImage?: () => HTMLCanvasElement | HTMLImageElement | undefined
  highlightSpeech?: (start: number, end: number) => void
  destroy: () => void
}
export type CreateEngine = (host: HTMLElement, file: File, prefs: Preferences, events: Events) => Engine
