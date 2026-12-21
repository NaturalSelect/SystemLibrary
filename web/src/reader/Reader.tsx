import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  Check,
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
  X,
} from 'lucide-react'
import {
  applyMark,
  getFile,
  getMarks,
  HttpError,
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
import type { Engine, Entry, Position, Selection } from './engine'
import { colors, NoteEditor, Notes } from './Notes'
import { defaults, Settings } from './settings'
import './reader.css'

const panels = { toc: '目录', search: '书内搜索', notes: '书签与笔记', settings: '阅读设置', timer: '定时翻页' }
type Panel = keyof typeof panels

export default function Reader({
  book,
  user,
  close,
  notify,
}: {
  book: Book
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
  const [marks, setMarks] = useState<Mark[]>([])
  const [selection, setSelection] = useState<Selection | null>(null)
  const [editing, setEditing] = useState<Mark | null>(null)
  const [speaking, setSpeaking] = useState(false)
  const [timer, setTimer] = useState(0)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Entry[]>([])
  const [searching, setSearching] = useState(false)
  const [syncState, setSyncState] = useState('')
  const fixed = book.format === 'pdf' || book.format === 'cbz'
  const comic = book.format === 'cbz'
  const bookmark = marks.find((m) => !m.quote && m.locator === position.locator)
  const exit = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    close()
  }
  function navigate(target: string | number) {
    setPanel(null)
    setSelection(null)
    engine.current?.go(target)
  }
  function turn(delta: -1 | 1) {
    setSelection(null)
    engine.current?.turn(delta)
  }
  function show(name: Panel) {
    setPanel((p) => (p === name ? null : name))
    setChrome(true)
    setSelection(null)
  }
  useEffect(() => {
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
      const reader = factory(host.current!, file, prefs, {
        move,
        select: setSelection,
        error: notify,
        tap(side) {
          if (side === 'center') setChrome((v) => !v)
          else turn(side === 'left' ? -1 : 1)
        },
      })
      engine.current = reader
      await reader.open(book.progress.locator || '')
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
      cancelled = true
      clearInterval(interval)
      clearTimeout(debounce)
      document.removeEventListener('visibilitychange', flush)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', reconnect)
      flush()
      void updateCopy(book)
      engine.current?.destroy()
      engine.current = null
    }
  }, [book])
  useEffect(() => {
    if (!ready) return
    engine.current?.highlight(marks.filter((m) => m.quote))
    void updateCopy(book, marks)
  }, [ready, marks, book])
  useEffect(() => {
    if (!ready) return
    engine.current?.configure(prefs)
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
  }, [prefs, ready])
  useEffect(() => {
    if (!timer || panel || editing) return
    const t = setInterval(() => {
      if (!document.hidden) turn(1)
    }, timer * 1000)
    return () => clearInterval(t)
  }, [timer, panel, editing])
  useEffect(() => {
    if (!speaking) return
    const text = engine.current?.text()
    if (!text) {
      notify('本页没有可朗读的文字')
      setSpeaking(false)
      return
    }
    let stop = false
    const chunks = text.match(/[\s\S]{1,150}(?:[。！？.!?\s]|$)|[\s\S]{1,150}/gu) ?? []
    function speak(index: number) {
      if (stop) return
      if (index >= chunks.length) {
        if (position.fraction >= 0.9999) setSpeaking(false)
        else turn(1)
        return
      }
      const line = new SpeechSynthesisUtterance(chunks[index])
      line.rate = prefs.speed
      line.lang = book.language || (/[\u4e00-\u9fff]/.test(chunks[index]) ? 'zh-CN' : 'en-US')
      line.onend = () => speak(index + 1)
      line.onerror = () => {
        if (!stop) {
          setSpeaking(false)
          notify('朗读失败，请检查设备语音包')
        }
      }
      speechSynthesis.speak(line)
    }
    speak(0)
    return () => {
      stop = true
      speechSynthesis.cancel()
    }
  }, [speaking, position.locator, prefs.speed])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (editing || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        if (panel) setPanel(null)
        else setChrome((v) => !v)
        return
      }
      if (panel || (e.target as HTMLElement)?.tagName === 'INPUT') return
      if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) turn(-1)
      else if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) turn(1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [editing, panel])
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
    return { ...position, id: uid(), color, quote: '', note: '', ...selected }
  }
  async function changeMark(mark: Mark, remove = false) {
    const synced = await writeMark(book, mark, remove)
    setMarks((existing) => applyMark(existing, mark, remove))
    setSelection(null)
    notify(!synced ? '已保存到本机，联网后同步' : remove ? '已移除' : '标注已保存')
  }
  const markAction = (m: Mark, remove = false) => changeMark(m, remove).catch((e) => notify(message(e)))
  const list = panel === 'toc' ? engine.current?.toc : results
  return (
    <main className={`reader ${chrome || !ready ? '' : 'immersive'}`} data-theme={prefs.theme}>
      <div className="read-host" ref={host} />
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
      <header className="read-top">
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
            {!comic && 'speechSynthesis' in window && (
              <Icon
                icon={speaking ? Pause : Headphones}
                active={speaking}
                label={speaking ? '停止朗读' : '朗读'}
                onClick={() => {
                  setTimer(0)
                  setSpeaking((v) => !v)
                }}
              />
            )}
            <Icon icon={Timer} label="定时翻页" active={!!timer} onClick={() => show('timer')} />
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
        <footer className="read-bottom">
          <div className="scrub">
            <Icon icon={ChevronLeft} label="上一页" onClick={() => turn(-1)} />
            <input
              aria-label="阅读进度"
              type="range"
              min={0}
              max={1000}
              value={drag ?? Math.round((position.fraction || 0) * 1000)}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (e.nativeEvent.type === 'input') setDrag(n)
              }}
              onPointerUp={(e) => {
                navigate(Number(e.currentTarget.value) / 1000)
                setDrag(undefined)
              }}
              onPointerCancel={() => setDrag(undefined)}
              onKeyUp={(e) => {
                navigate(Number(e.currentTarget.value) / 1000)
                setDrag(undefined)
              }}
            />
            <small>{percent(drag === undefined ? position.fraction : drag / 1000)}</small>
            <Icon icon={ChevronRight} label="下一页" onClick={() => turn(1)} />
          </div>
          <div className="read-actions">
            <button onClick={() => show('toc')}>
              <List />
              目录
            </button>
            {!comic && (
              <button onClick={() => show('search')}>
                <Search />
                搜索
              </button>
            )}
            <button onClick={() => show('notes')}>
              <NotebookPen />
              笔记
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
          <Icon icon={X} label="取消选择" onClick={() => setSelection(null)} />
        </div>
      )}
      {panel && (
        <>
          <button aria-label="收起面板" className="read-mask" onClick={() => setPanel(null)} />
          <aside className="reader-panel">
            <header>
              <h2>{panels[panel]}</h2>
              <Icon icon={X} label="关闭面板" onClick={() => setPanel(null)} />
            </header>
            {panel === 'settings' && <Settings value={prefs} onChange={setPrefs} fixed={fixed} comic={comic} />}
            {panel === 'timer' &&
              [0, 10, 20, 30, 45, 60, 90].map((n) => (
                <button
                  className="entry"
                  key={n}
                  onClick={() => {
                    setSpeaking(false)
                    setTimer(n)
                    setPanel(null)
                  }}
                >
                  {timer === n && <Check size={16} />}
                  {n ? `每 ${n} 秒翻页` : '关闭'}
                </button>
              ))}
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
                  className={`entry ${item.label === position.chapter ? 'current' : ''}`}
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
                go={navigate}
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
