import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  WandSparkles,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Copy,
  Headphones,
  List,
  Maximize,
  NotebookPen,
  Pause,
  Pencil,
  Search,
  Settings2,
  Timer,
  Undo2,
  X,
} from 'lucide-react'
import {
  applyMark,
  getFile,
  getMarks,
  HttpError,
  isComic,
  isFixed,
  message,
  percent,
  record,
  request,
  sync,
  syncMarks,
  uid,
  updateCopy,
  writeMark,
  type Book,
  type Mark,
  type Notice,
  type User,
} from '../data'
import { Icon } from '../ui'
import type { Engine, Entry, Position, Selection, MarkStyle } from './engine'
import { colors, NoteEditor, Notes, MarkStyles } from './Notes'
import { defaults, Settings, useTheme } from './settings'
import { useReadingAids, Aids } from './Aids'
import { Study } from './Study'
import { Ink, inkPage } from './Ink'
import './reader.css'

const panels = {
  toc: '目录',
  search: '书内搜索',
  notes: '书签与笔记',
  settings: '阅读设置',
  timer: '阅读辅助',
  study: '阅读工具',
}
type Panel = keyof typeof panels

function volumeTurn({ key, code }: KeyboardEvent) {
  for (const name of [key, code]) {
    if (name === 'AudioVolumeDown' || name === 'VolumeDown') return 1
    if (name === 'AudioVolumeUp' || name === 'VolumeUp') return -1
  }
}

export default function Reader({
  book,
  target,
  user,
  close,
  notify,
}: {
  book: Book
  target?: string
  user: User
  close: () => void
  notify: Notice
}) {
  const host = useRef<HTMLDivElement>(null)
  const engine = useRef<Engine | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [chrome, setChrome] = useState(true)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [prefs, setPrefs] = useState({ ...defaults, ...user.preferences })
  const [position, setPosition] = useState(book.progress)
  const [drag, setDrag] = useState<number>()
  const [returnTo, setReturnTo] = useState<Position | undefined>(target ? book.progress : undefined)
  const currentEntry = useRef<HTMLButtonElement>(null)
  const [marks, setMarks] = useState<Mark[]>([])
  const [selection, setSelection] = useState<Selection | null>(null)
  const [editing, setEditing] = useState<Mark | null>(null)
  const [style, setStyle] = useState<MarkStyle>('highlight')
  const [lookup, setLookup] = useState<string>()
  const [drawing, setDrawing] = useState(false)
  const initial = useRef(target)
  const theme = useTheme(prefs.theme)
  const aids = useReadingAids(
    engine,
    position.locator,
    prefs,
    book.language,
    !ready || !!panel || !!editing || drawing,
    notify,
  )
  const speaking = aids.mode?.kind === 'speech'
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Entry[]>([])
  const [searching, setSearching] = useState(false)
  const [syncState, setSyncState] = useState('')
  const fixed = isFixed(book.format)
  const comic = isComic(book.format)
  const pdf = book.format === 'pdf'
  const reflow = pdf && prefs.pdfReflow
  const canRead = !comic
  const vertical = !fixed && prefs.vertical
  const bookmark = marks.find((m) => m.style !== 'ink' && !m.quote && m.locator === position.locator)
  const tap = useEffectEvent((side: 'left' | 'right' | 'center') => {
    if (drawing) return
    if (side === 'center') setChrome((v) => !v)
    else turn((side === 'left') !== prefs.rtl ? -1 : 1)
  })
  function tools(quote?: string) {
    setLookup(quote)
    show('study')
  }
  function clearSelection() {
    if (!selection) return
    engine.current?.clearSelection()
    setSelection(null)
  }
  function speak(text: string) {
    clearSelection()
    setPanel(null)
    aids.start({ kind: 'speech', text })
  }
  const exit = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    close()
  }
  function navigate(target: string | number, fraction?: number) {
    setPanel(null)
    clearSelection()
    setReturnTo(target === returnTo?.locator ? undefined : position)
    engine.current?.go(target, fraction)
  }
  function turn(delta: -1 | 1) {
    clearSelection()
    engine.current?.turn(delta)
  }
  function show(name: Panel) {
    if (pdf && name === 'settings') setDrawing(false)
    setPanel((p) => (p === name ? null : name))
    setChrome(true)
    clearSelection()
  }
  useLayoutEffect(() => {
    if (panel === 'toc') currentEntry.current?.scrollIntoView({ block: 'center' })
  }, [panel])
  useLayoutEffect(() => {
    setReady(false)
    let cancelled = false
    let last: Position | undefined
    let changed = false
    let tick = Date.now()
    let seconds = 0
    let debounce = 0
    function account() {
      const now = Date.now()
      if (last && tick) seconds += Math.max(0, Math.min(30, (now - tick) / 1000))
      tick = document.hidden ? 0 : now
    }
    function flush() {
      if (last) engine.current?.flushScroll()
      account()
      if (!last || (!changed && seconds < 1)) return
      changed = false
      record(book, last, Math.floor(seconds))
      seconds %= 1
      if (!navigator.onLine) setSyncState('进度已保存到本机')
      else
        sync(book)
          .then(() => setSyncState(''))
          .catch((e) => {
            setSyncState(
              e instanceof HttpError && e.status === 409 ? '进度有冲突，返回书库选择版本' : '进度待同步',
            )
          })
    }
    function move(pos: Position) {
      if (cancelled) return
      if (!last) tick = document.hidden ? 0 : Date.now()
      last = pos
      changed = true
      setPosition(pos)
      clearTimeout(debounce)
      debounce = window.setTimeout(flush, 1000)
    }
    async function open() {
      const [file, saved, factory] = await Promise.all([
        getFile(book),
        getMarks(book),
        fixed ? import('./fixed').then((m) => m.createFixed) : import('./flow').then((m) => m.createFlow),
      ])
      if (cancelled) return
      const reader = factory(
        host.current!,
        file,
        { ...prefs, theme },
        {
          move,
          select: setSelection,
          error: notify,
          tap: (side) => tap(side),
        },
      )
      engine.current = reader
      await reader.open(
        initial.current || book.progress.locator || '',
        initial.current ? undefined : book.progress.fraction,
      )
      initial.current = undefined
      if (cancelled) return
      setMarks(saved)
      setReady(true)
    }
    open().catch((e) => {
      if (!cancelled)
        setError(
          e instanceof HttpError
            ? e.message
            : navigator.onLine
              ? `无法打开这本书，请检查文件是否完整或受加密保护。${e.message || ''}`
              : '此书未保存到设备，请联网后再试。',
        )
    })
    const interval = window.setInterval(flush, 20000)
    document.addEventListener('visibilitychange', flush)
    window.addEventListener('pagehide', flush)
    function reconnect() {
      flush()
      Promise.all([sync(book), syncMarks(book)])
        .then(() => setSyncState(''))
        .catch((e) => setSyncState(message(e)))
    }
    window.addEventListener('online', reconnect)
    return () => {
      // NOTE: The final scroll position needs the chapter frame still attached.
      flush()
      cancelled = true
      clearInterval(interval)
      clearTimeout(debounce)
      document.removeEventListener('visibilitychange', flush)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', reconnect)
      void updateCopy(book)
      engine.current?.destroy()
      engine.current = null
    }
  }, [book, vertical])
  useEffect(() => {
    if (!ready) return
    engine.current?.highlight(marks.filter((m) => m.quote && m.style !== 'ink'))
    void updateCopy(book, marks)
  }, [ready, marks, book])
  useEffect(() => {
    if (ready) engine.current?.configure({ ...prefs, theme })
  }, [prefs, ready, theme])
  useEffect(() => {
    if (JSON.stringify(prefs) === JSON.stringify({ ...defaults, ...user.preferences })) return
    user.preferences = prefs
    if (localStorage.getItem('offline')) localStorage.setItem('offline', JSON.stringify(user))
    let sent = false
    const save = () => {
      sent = true
      void request('/api/preferences', 'PUT', prefs).catch(() => notify('设置暂未同步'))
    }
    const t = window.setTimeout(save, 400)
    return () => {
      clearTimeout(t)
      if (!host.current && !sent) save()
    }
  }, [prefs])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (editing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (e.key === 'Escape') {
        if (panel) setPanel(null)
        else if (selection) clearSelection()
        else if (drawing) setDrawing(false)
        else if (ready) setChrome((v) => !v)
        return
      }
      if (!ready || panel || drawing) return
      if (e.key === ' ' && e.target instanceof HTMLButtonElement) return
      const volume = prefs.volumeKeys && volumeTurn(e)
      let direction: 'left' | 'right' | -1 | 1
      if (volume) {
        if (selection || e.shiftKey) return
        direction = volume
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') direction = e.key === 'ArrowLeft' ? 'left' : 'right'
      else if (['ArrowUp', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) direction = -1
      else if (['ArrowDown', 'PageDown', ' '].includes(e.key)) direction = 1
      else return
      e.preventDefault()
      if (e.repeat && (volume || engine.current?.navigating)) return
      if (typeof direction === 'string') tap(direction)
      else turn(direction)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [editing, panel, drawing, ready, selection, prefs.volumeKeys])
  useEffect(() => {
    if (panel !== 'search' || !query.trim()) {
      setSearching(false)
      return
    }
    const controller = new AbortController()
    const run = async () => {
      const hits: Entry[] = []
      setSearching(true)
      try {
        for await (const hit of engine.current!.search(query.trim(), controller.signal)) {
          if (controller.signal.aborted) return
          hits.push(hit)
          if (hits.length % 10 === 0) setResults([...hits])
          if (hits.length === 200) break
        }
        if (!controller.signal.aborted) setResults(hits)
      } catch {
        if (!controller.signal.aborted) notify('搜索失败')
      } finally {
        if (!controller.signal.aborted) setSearching(false)
      }
    }
    const t = setTimeout(run, 380)
    return () => {
      clearTimeout(t)
      controller.abort()
    }
  }, [query, panel])
  function draft(color: string, selected?: Selection | null): Mark {
    return {
      ...position,
      id: uid(),
      color,
      style: selected ? style : 'highlight',
      tags: [],
      quote: '',
      note: '',
      ...selected,
    }
  }
  async function changeMark(mark: Mark, remove = false) {
    const synced = await writeMark(book, mark, remove)
    setMarks((existing) => applyMark(existing, mark, remove))
    clearSelection()
    notify(!synced ? '已保存到本机，联网后同步' : remove ? '已移除' : '标注已保存')
  }
  const markAction = (m: Mark, remove = false) => changeMark(m, remove).catch((e) => notify(message(e)))
  const list = panel === 'toc' ? engine.current?.toc : results
  const chapter = panel === 'toc' ? engine.current?.currentEntry() : undefined
  const pages = ready ? engine.current?.pages?.() : undefined
  const byPage = pages && !reflow
  const max = byPage ? pages.count : Math.max(1000, pages?.count ?? 0)
  const value = byPage ? pages.current : Math.round((position.fraction || 0) * max)
  const previewPage =
    drag === undefined || !pages
      ? undefined
      : byPage
        ? drag
        : Math.min(pages.count, Math.floor((drag / max) * pages.count) + 1)
  const preview = pages && previewPage !== undefined ? `${previewPage} / ${pages.count}` : position.label
  const progress = percent(drag === undefined ? position.fraction : drag / max)
  function seek() {
    if (drag !== undefined && drag !== value) navigate(previewPage ?? drag / max, reflow ? drag / max : undefined)
    setDrag(undefined)
  }
  return (
    <main
      className={`reader ${chrome || !ready ? '' : 'immersive'}`}
      data-theme={theme}
      style={theme === 'custom' ? ({ '--paper': prefs.paper, '--ink': prefs.ink } as CSSProperties) : undefined}
    >
      <div className="read-host" ref={host} />
      {ready && aids.overlay}
      {ready && fixed && !reflow && (
        <Ink
          host={host.current!}
          marks={marks}
          active={drawing}
          close={() => setDrawing(false)}
          save={(locator, color) => markAction({ ...draft(color), style: 'ink', locator })}
        />
      )}
      <div className="running-head">{position.chapter || book.title}</div>
      <div className="running-foot">
        {position.label} · {percent(position.fraction)}
      </div>
      {!ready && (
        <div className="reader-state">
          <BookOpen size={40} />
          <p>{error || '正在排版…'}</p>
          {error && (
            <button className="primary" onClick={exit}>
              返回书库
            </button>
          )}
        </div>
      )}
      <header className="read-top" inert={!chrome || !!panel}>
        <Icon icon={ArrowLeft} label="返回书库" onClick={exit} />
        <div className="read-title">
          <b>{book.title}</b>
          <small>{position.chapter || book.author}</small>
        </div>
        {ready && (
          <>
            {syncState && (
              <span className="sync-status" title={syncState}>
                <CloudOff size={15} />
                {syncState}
              </span>
            )}
            {pdf && !drawing && (
              <button
                className="pdf-mode"
                aria-label={reflow ? '切换到 PDF 原版' : '切换到文字重排'}
                onClick={() => {
                  clearSelection()
                  setPrefs({ ...prefs, pdfReflow: !reflow })
                }}
              >
                {reflow ? '原版' : '重排'}
              </button>
            )}
            {(canRead || speaking) && 'speechSynthesis' in window && (
              <Icon
                icon={speaking ? Pause : Headphones}
                active={speaking}
                label={speaking ? '停止朗读' : '朗读'}
                onClick={() => aids.start(speaking ? null : { kind: 'speech' })}
              />
            )}
            <Icon
              icon={Timer}
              label="定时翻页"
              active={!!aids.mode || aids.ruler || !!aids.sleep}
              onClick={() => show('timer')}
            />
            <Icon
              icon={bookmark ? BookmarkCheck : Bookmark}
              active={!!bookmark}
              disabled={!position.locator}
              label={bookmark ? '移除书签' : '添加书签'}
              onClick={() => markAction(bookmark || draft(colors[0]), !!bookmark)}
            />
            {document.fullscreenEnabled && (
              <Icon
                icon={Maximize}
                label="切换全屏"
                onClick={() => {
                  void (document.fullscreenElement
                    ? document.exitFullscreen()
                    : document.documentElement.requestFullscreen())
                }}
              />
            )}
          </>
        )}
      </header>
      {ready && (
        <footer className="read-bottom" inert={!chrome || !!panel}>
          <div className="scrub" dir={prefs.rtl ? 'rtl' : 'ltr'}>
            <Icon icon={prefs.rtl ? ChevronRight : ChevronLeft} label="上一页" onClick={() => turn(-1)} />
            {returnTo?.locator && (
              <Icon
                icon={Undo2}
                label="返回跳转前的位置"
                onClick={() => navigate(returnTo.locator, returnTo.fraction)}
              />
            )}
            <input
              aria-label="阅读进度"
              aria-valuetext={pages ? `第 ${previewPage ?? pages.current} 页，共 ${pages.count} 页` : progress}
              type="range"
              min={byPage ? 1 : 0}
              max={max}
              value={drag ?? value}
              onChange={(e) => setDrag(e.currentTarget.valueAsNumber)}
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerUp={seek}
              onPointerCancel={() => setDrag(undefined)}
              onBlur={() => setDrag(undefined)}
              onKeyUp={seek}
            />
            <small dir="ltr">
              {pages && <span>{preview}</span>}
              {progress}
            </small>
            <Icon icon={prefs.rtl ? ChevronLeft : ChevronRight} label="下一页" onClick={() => turn(1)} />
          </div>
          <div className="read-actions">
            <button onClick={() => show('toc')}>
              <List />
              目录
            </button>
            {canRead && (
              <button onClick={() => show('search')}>
                <Search />
                搜索
              </button>
            )}
            <button onClick={() => show('notes')}>
              <NotebookPen />
              笔记
            </button>
            <button onClick={() => tools()}>
              <WandSparkles />
              工具
            </button>
            <button onClick={() => show('settings')}>
              <Settings2 />
              设置
            </button>
          </div>
        </footer>
      )}
      {selection && !panel && !editing && (
        <div className="selection" onPointerDown={(e) => e.preventDefault()}>
          <MarkStyles style={style} change={setStyle} />
          {colors.map((c) => (
            <button
              key={c}
              className="swatch"
              aria-label={`高亮 ${c}`}
              style={{ background: c }}
              onClick={() => markAction(draft(c, selection))}
            />
          ))}
          <Icon icon={Pencil} label="写想法" onClick={() => setEditing(draft(colors[0], selection))} />
          {navigator.clipboard && (
            <Icon
              icon={Copy}
              label="复制"
              onClick={() =>
                navigator.clipboard
                  .writeText(selection.quote)
                  .then(() => notify('已复制'))
                  .catch(() => notify('请使用系统复制功能'))
              }
            />
          )}
          <Icon icon={X} label="取消选择" onClick={clearSelection} />
          <div className="row">
            <button
              onClick={() => {
                setResults([])
                setQuery(selection.quote)
                show('search')
              }}
            >
              书内搜索
            </button>
            <button onClick={() => tools(selection.quote)}>查词</button>
            {'speechSynthesis' in window && <button onClick={() => speak(selection.quote)}>朗读选文</button>}
          </div>
        </div>
      )}
      {panel && (
        <>
          <button aria-label="收起面板" className="read-mask" onClick={() => setPanel(null)} />
          <aside className="reader-panel">
            <header>
              <h2>{panels[panel]}</h2>
              <Icon icon={X} label="关闭面板" onClick={() => setPanel(null)} />
              {panel === 'toc' && pages && (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    navigate(Number(new FormData(e.currentTarget).get('page')))
                  }}
                >
                  <input
                    aria-label="页码"
                    type="number"
                    name="page"
                    placeholder={`共 ${pages.count} 页`}
                    min={1}
                    max={pages.count}
                    required
                  />
                  <button className="soft">跳页</button>
                </form>
              )}
            </header>
            {panel === 'settings' && (
              <Settings value={prefs} onChange={setPrefs} fixed={fixed} comic={comic} pdf={pdf} />
            )}
            {panel === 'timer' && (
              <Aids
                aids={aids}
                scroll={() => setPrefs({ ...prefs, scroll: true })}
                canRead={canRead}
                close={() => setPanel(null)}
              />
            )}
            {panel === 'study' && ready && (
              <Study
                engine={engine.current!}
                user={user}
                quote={lookup}
                speak={speak}
                draw={
                  fixed && !reflow
                    ? () => {
                        setDrawing(true)
                        setPanel(null)
                        aids.start(null)
                        aids.setRuler(false)
                      }
                    : undefined
                }
              />
            )}
            {panel === 'search' && (
              <>
                <input
                  className="query"
                  type="search"
                  autoFocus
                  placeholder="搜索全书…"
                  value={query}
                  onChange={(e) => {
                    setResults([])
                    setQuery(e.target.value)
                  }}
                />
                <p className="hint">
                  {searching
                    ? '搜索中…'
                    : query.trim()
                      ? `${results.length} 条结果，最多显示 200 条`
                      : '输入要查找的文字'}
                </p>
              </>
            )}
            {(panel === 'toc' || panel === 'search') &&
              list?.map((item, i) => (
                <button
                  ref={item === chapter ? currentEntry : undefined}
                  aria-current={item === chapter ? 'location' : undefined}
                  className={`entry ${item === chapter ? 'current' : ''}`}
                  key={i}
                  style={{ paddingLeft: 12 + Math.min(item.depth, 6) * 14 }}
                  onClick={() => navigate(item.target)}
                >
                  {item.label}
                </button>
              ))}
            {panel === 'notes' && (
              <Notes
                book={book}
                marks={marks}
                go={(locator) => navigate(inkPage(locator))}
                add={changeMark}
                edit={setEditing}
                remove={(m) => markAction(m, true)}
              />
            )}
          </aside>
        </>
      )}
      {editing && <NoteEditor mark={editing} close={() => setEditing(null)} save={(m) => changeMark(m)} />}
    </main>
  )
}
