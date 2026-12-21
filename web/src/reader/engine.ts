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
  animated: boolean
  css: string
  scroll: boolean
  zoom: number
  spread: boolean
  rotation: number
  crop: number
  columns: number
  speed: number
  voice: string
}
export type Events = {
  move: (position: Position) => void
  select: (selection: Selection | null) => void
  tap: (side: 'left' | 'center' | 'right') => void
  error: (message: string) => void
}
export interface Engine {
  toc: Entry[]
  currentEntry: () => Entry | undefined
  clearSelection: () => void
  flushScroll: () => void
  open: (locator: string) => Promise<void>
  go: (target: string | number) => void
  turn: (delta: -1 | 1) => void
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
