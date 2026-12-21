declare module 'foliate-js/view.js' {
  interface Item {
    label: string
    href?: string
    subitems?: Item[]
  }
  export class View extends HTMLElement {
    book: { toc?: Item[]; sections: unknown[]; destroy?: () => void }
    renderer: HTMLElement & { setStyles?: (css: string) => void; page: number; pages: number }
    lastLocation?: {
      range?: Range
      cfi: string
      fraction: number
      tocItem?: Item
      section?: { current: number; total: number }
    }
    open(book: unknown): Promise<void>
    init(options: { lastLocation: string }): Promise<void>
    close(): void
    next(): Promise<void>
    prev(): Promise<void>
    goTo(target: number | string): Promise<unknown>
    goToFraction(n: number): Promise<void>
    getCFI(index: number, range?: Range): string
    search(opts: {
      query: string
    }): AsyncGenerator<
      'done' | { subitems?: { cfi: string; excerpt: { pre: string; match: string; post: string } }[] }
    >
    addAnnotation(mark: { value: string; color: string }, remove?: boolean): Promise<unknown>
  }
}
declare module 'foliate-js/overlayer.js' {
  export class Overlayer {
    static highlight: (rects: DOMRect[], options: { color: string }) => SVGElement
  }
}
