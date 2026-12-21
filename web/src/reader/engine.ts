export type Position = { locator: string; fraction: number; chapter: string; label: string }
export type Entry = { label: string; target: string; depth: number }
export type Selection = { locator: string; quote: string }
export type Highlight = Selection & { color: string }
export type Preferences = {
  theme: 'paper' | 'light' | 'sage' | 'night'
  font: 'serif' | 'sans-serif' | 'monospace'
  size: number
  spacing: number
  width: number
  scroll: boolean
  zoom: number
  columns: number
  speed: number
}
export type Events = {
  move: (position: Position) => void
  select: (selection: Selection | null) => void
  tap: (side: 'left' | 'center' | 'right') => void
  error: (message: string) => void
}
export interface Engine {
  toc: Entry[]
  open: (locator: string) => Promise<void>
  go: (target: string | number) => void
  turn: (delta: -1 | 1) => void
  configure: (prefs: Preferences) => void
  search: (query: string, signal: AbortSignal) => AsyncGenerator<Entry>
  highlight: (marks: Highlight[]) => void
  text: () => string
  destroy: () => void
}
export type CreateEngine = (host: HTMLElement, file: File, prefs: Preferences, events: Events) => Engine
