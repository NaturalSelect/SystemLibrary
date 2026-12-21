import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BarChart3,
  BookCheck,
  BookMarked,
  BookOpen,
  Check,
  ChevronRight,
  CloudDownload,
  Ellipsis,
  Heart,
  LayoutGrid,
  LibraryBig,
  List,
  Menu,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  UserRound,
  X,
} from 'lucide-react'
import {
  bookURL,
  cacheBook,
  clearProgress,
  copies,
  dateKey,
  duration,
  forget,
  formats,
  get,
  HttpError,
  message,
  pending,
  percent,
  request,
  resolveConflict,
  sync,
  syncMarks,
  uncache,
  updateCopy,
  uploadBook,
  type Book,
  type Library,
  type Notice,
  type User,
} from './data'
import { Account, Cover, Details } from './Dialogs'
import { Brand, Icon, Modal } from './ui'
import { AllNotes } from './AllNotes'

const Reader = lazy(() => import('./reader/Reader'))
const menus = [
  { label: '全部图书', icon: LibraryBig },
  { label: '正在阅读', icon: BookOpen },
  { label: '我的收藏', icon: Heart },
  { label: '已读完', icon: BookCheck },
  { label: '离线图书', icon: CloudDownload },
  { label: '阅读统计', icon: BarChart3 },
  { label: '全部笔记', icon: NotebookPen },
]
function Statistics({ library }: { library: Library }) {
  const { books, days } = library
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date()
    d.setDate(d.getDate() + i - 6)
    return { day: dateKey(d), seconds: days[dateKey(d)] || 0 }
  })
  const max = Math.max(1, ...week.map((d) => d.seconds))
  return (
    <section className="stats">
      <div className="metrics">
        {[
          ['累计阅读', duration(Object.values(days).reduce((a, b) => a + b, 0))],
          ['阅读天数', `${Object.keys(days).length} 天`],
          ['今日阅读', duration(days[dateKey()] || 0)],
          ['已读完', `${books.filter((b) => b.finished).length} 本`],
        ].map(([label, value]) => (
          <article key={label}>
            <small>{label}</small>
            <h2>{value}</h2>
          </article>
        ))}
      </div>
      <article>
        <h2>最近七天</h2>
        <div className="chart">
          {week.map((d) => (
            <div key={d.day}>
              <small>{duration(d.seconds)}</small>
              <span style={{ height: `${Math.max(2, (d.seconds / max) * 76)}%` }} />
              <small>{d.day.slice(5)}</small>
            </div>
          ))}
        </div>
      </article>
      <article>
        <h2>读得最久</h2>
        {books
          .filter((b) => b.seconds)
          .sort((a, b) => b.seconds - a.seconds)
          .slice(0, 10)
          .map((b) => (
            <div className="rank" key={b.id}>
              <span>{b.title}</span>
              <small>{duration(b.seconds)}</small>
            </div>
          ))}
        {!books.some((b) => b.seconds) && <p className="hint">开始阅读后，这里会记录每本书的阅读时长。</p>}
      </article>
    </section>
  )
}

export function Shelf({ user, notify, leave }: { user: User; notify: Notice; leave: () => void }) {
  const [library, setLibrary] = useState<Library>({ books: [], days: {} })
  const [cached, setCached] = useState<string[]>([])
  const [ready, setReady] = useState(false)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [conflict, setConflict] = useState<Book>()
  const [active, setActive] = useState<Book>()
  const [target, setTarget] = useState<string>()
  const [usage, setUsage] = useState('')
  const [saving, setSaving] = useState('')
  const [detail, setDetail] = useState('')
  const [account, setAccount] = useState(false)
  const [menu, setMenu] = useState(false)
  const [tab, setTab] = useState(0)
  const [shelf, setShelf] = useState('')
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState('')
  const [format, setFormat] = useState('')
  const [filter, setFilter] = useState(false)
  const [sort, setSort] = useState('最近入库')
  const [rows, setRows] = useState(localStorage.getItem('layout') === 'rows')
  const [uploading, setUploading] = useState<{ label: string; fraction: number }>()
  const [errors, setErrors] = useState<string[]>([])
  const [drag, setDrag] = useState(false)
  const [selected, setSelected] = useState<string[] | null>(null)
  const [groupName, setGroupName] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const refreshIndex = useRef(0)
  const books = library.books
  const chosen = books.find((b) => b.id === detail)
  const shelves = [...new Set(books.flatMap((b) => b.shelves))].sort()
  const tags = [...new Set(books.flatMap((b) => b.tags))].sort()
  const inProgress = books
    .filter((b) => b.last_read && !b.finished)
    .sort((a, b) => b.last_read!.localeCompare(a.last_read!))
  const recent = inProgress[0]
  const groups = [
    books,
    inProgress,
    books.filter((b) => b.favorite),
    books.filter((b) => b.finished),
    books.filter((b) => cached.includes(b.id)),
    books,
  ]
  const collection = shelf ? books.filter((b) => b.shelves.includes(shelf)) : (groups[tab] ?? [])
  const visible = collection.filter(
    (b) =>
      (!tag || b.tags.includes(tag)) &&
      (!format || b.format === format) &&
      [b.title, b.author, b.publisher, b.isbn, ...b.tags, ...b.shelves]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  )
  if (sort === '书名') visible.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  if (sort === '评分') visible.sort((a, b) => b.rating - a.rating)
  if (sort === '最近阅读') visible.sort((a, b) => (b.last_read || '').localeCompare(a.last_read || ''))
  if (sort === '阅读进度') visible.sort((a, b) => (b.progress.fraction || 0) - (a.progress.fraction || 0))
  const home = tab === 0 && !shelf && !query && !format && !tag && !selected
  const title = shelf || menus[tab].label
  async function refresh() {
    const index = ++refreshIndex.current
    try {
      const files = await copies(user)
      const ids = files.map((f) => f.book.id)
      const size = (n: number) => (n / 1024 / 1024).toFixed(1) + ' MiB'
      const estimate = await navigator.storage?.estimate?.().catch(() => undefined)
      const available = estimate?.quota ? ` · 浏览器可用约 ${size(estimate.quota - (estimate.usage ?? 0))}` : ''
      const usage = `离线文件 ${size(files.reduce((n, f) => n + f.file.size, 0))}${available}`
      let data: Library
      let disconnected = false
      try {
        data = await get<Library>('/api/library')
        let updated = false
        for (const b of data.books.filter(pending)) {
          try {
            await sync(b)
            updated = true
          } catch (e) {
            if (e instanceof HttpError && e.status === 409) {
              setConflict(b)
              break
            }
            throw e
          }
        }
        if (updated) data = await get<Library>('/api/library')
        for (const file of files) {
          const current = data.books.find((b) => b.id === file.book.id)
          if (!current) {
            if (!file.changes?.length && !pending(file.book)) await uncache(file.book.id)
            else notify(`《${file.book.title}》已不在书库，保留未同步的本机副本`)
          } else {
            if (file.changes?.length) await syncMarks(current)
            if (current.revision !== file.book.revision) await updateCopy(current)
          }
        }
      } catch (e) {
        if (!(e instanceof TypeError)) throw e
        disconnected = true
        data = {
          books: files.map(({ book }) => {
            const update = pending(book)
            return update ? { ...book, progress: update.progress, revision: update.revision } : book
          }),
          days: {},
        }
      }
      if (index !== refreshIndex.current) return
      setCached(ids)
      setUsage(usage)
      setOffline(disconnected)
      setLibrary(data)
      setReady(true)
      const locationBook = data.books.find((b) => `#read/${b.id}` === location.hash)
      if (locationBook && (disconnected || !pending(locationBook))) {
        setTarget(undefined)
        setActive({ ...locationBook })
      }
    } catch (e) {
      notify(message(e))
    }
  }
  useEffect(() => {
    if (active) return
    void refresh()
    function reload() {
      if (!document.hidden) void refresh()
    }
    window.addEventListener('online', reload)
    window.addEventListener('offline', reload)
    document.addEventListener('visibilitychange', reload)
    return () => {
      window.removeEventListener('online', reload)
      window.removeEventListener('offline', reload)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [active])
  useEffect(() => {
    function back() {
      if (!location.hash) setActive(undefined)
      else void refresh()
    }
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [])
  function read(book: Book, locator?: string) {
    if (selected) {
      setSelected(selected.includes(book.id) ? selected.filter((id) => id !== book.id) : [...selected, book.id])
      return
    }
    refreshIndex.current++
    setDetail('')
    history.pushState({ reading: true }, '', `#read/${book.id}`)
    setTarget(locator)
    setActive({ ...book })
  }
  function exitReader() {
    if (history.state?.reading) history.back()
    else {
      history.replaceState(null, '', location.pathname)
      setActive(undefined)
    }
  }
  function selectTab(index: number, group = '') {
    setShelf(group)
    setTab(index)
    setQuery('')
    setFormat('')
    setTag('')
    setMenu(false)
    setSelected(null)
    setFilter(false)
    window.scrollTo(0, 0)
  }
  async function upload(files: File[]) {
    if (uploading || !files.length) return
    const failed: string[] = []
    for (const [i, file] of files.entries()) {
      const label = `${i + 1} / ${files.length} · ${file.name}`
      const progress = (fraction: number) => setUploading({ label, fraction })
      progress(0)
      try {
        await uploadBook(file, progress)
      } catch (e) {
        failed.push(`${file.name}：${message(e)}`)
      }
    }
    setUploading(undefined)
    setErrors(failed)
    selectTab(0)
    await refresh()
    if (!failed.length) notify(`已导入 ${files.length} 本书`)
  }
  async function save(b: Book) {
    await request(bookURL(b), 'PUT', b)
    if (cached.includes(b.id)) await updateCopy(b)
    await refresh()
  }
  async function offlineBatch(remove: boolean) {
    if (!selected?.length || saving) return
    const batch = books.filter((b) => selected.includes(b.id) && cached.includes(b.id) === remove)
    if (!batch.length) return notify(remove ? '所选图书没有本机副本' : '所选图书已全部离线保存')
    if (remove && !confirm(`移除 ${batch.length} 本书的离线副本？原书不受影响。`)) return
    const failed: string[] = []
    for (const [i, book] of batch.entries()) {
      setSaving(`${i + 1} / ${batch.length} · ${book.title}`)
      try {
        if (remove) await uncache(book.id)
        else await cacheBook(book, user)
      } catch (e) {
        failed.push(`${book.title}：${message(e)}`)
      }
    }
    setSaving('')
    setSelected(null)
    setErrors(failed)
    await refresh()
    notify(`已${remove ? '移除' : '保存'} ${batch.length - failed.length} 本离线副本`)
  }
  async function bulk() {
    const group = groupName.trim()
    if (!group || !selected?.length || /[,，、]/.test(group)) return notify('请填写一个不含逗号的书架名并选择图书')
    try {
      for (const book of books.filter((b) => selected.includes(b.id))) {
        await request(bookURL(book), 'PUT', { ...book, shelves: [...new Set([...book.shelves, group])] })
      }
      setGroupName('')
      selectTab(0, group)
    } catch (e) {
      notify(message(e))
    }
    await refresh()
  }
  async function logout() {
    if (
      (books.some(pending) || (await copies(user)).some((f) => f.changes?.length)) &&
      !confirm('还有内容未同步，退出会清除本机副本、未同步的进度和笔记。继续？')
    )
      return
    await request('/api/session', 'DELETE')
    for (const b of books) clearProgress(b.id)
    await forget()
    leave()
  }
  if (active)
    return (
      <Suspense
        fallback={
          <div className="loading">
            <Brand />
          </div>
        }
      >
        <Reader book={active} target={target} user={user} notify={notify} close={exitReader} />
      </Suspense>
    )
  const importButton = (
    <button
      className="primary import"
      disabled={!!uploading || offline}
      onClick={() => fileInput.current?.click()}
    >
      <Plus />
      导入图书
    </button>
  )
  return (
    <div
      className="shell"
      onDragOver={(e) => {
        e.preventDefault()
        if (!offline && !uploading) setDrag(true)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (!offline) void upload(Array.from(e.dataTransfer.files))
      }}
    >
      <input
        ref={fileInput}
        hidden
        type="file"
        multiple
        accept={formats.map((f) => `.${f}`).join(',')}
        onChange={(e) => {
          void upload(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
      {drag && (
        <div className="drop" onDragLeave={() => setDrag(false)}>
          松开以导入图书
        </div>
      )}
      {menu && <button className="side-mask" aria-label="关闭菜单" onClick={() => setMenu(false)} />}
      <aside className={`sidebar ${menu ? 'expanded' : ''}`}>
        <Brand />
        <nav>
          {menus.map(({ label, icon: Symbol }, i) => (
            <button key={label} className={tab === i && !shelf ? 'current' : ''} onClick={() => selectTab(i)}>
              <Symbol />
              {label}
              {i < 5 && <small>{groups[i].length}</small>}
            </button>
          ))}
        </nav>
        <div className="shelves-title">
          我的书架
          <Icon
            icon={Plus}
            label="新建书架"
            onClick={() => {
              selectTab(0)
              setSelected([])
              setGroupName('')
            }}
          />
        </div>
        <nav className="shelves">
          {shelves.map((s) => (
            <button className={s === shelf ? 'current' : ''} key={s} onClick={() => selectTab(0, s)}>
              <BookMarked />
              <span>{s}</span>
            </button>
          ))}
          {!shelves.length && <p>点击加号，把好书归入书架。</p>}
        </nav>
        <button
          className="profile"
          onClick={() => {
            setMenu(false)
            setAccount(true)
          }}
        >
          <span>
            <UserRound />
          </span>
          <div>
            {user.name}
            <small>{user.admin ? '管理员' : '读者'}</small>
          </div>
          <ChevronRight />
        </button>
      </aside>
      <main className="library">
        <header className="topbar">
          <div className="mobile-menu">
            <Icon icon={Menu} label="菜单" onClick={() => setMenu(true)} />
          </div>
          <div className="field search">
            <Search />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                if (tab >= 5) setTab(0)
              }}
              placeholder="搜索书名、作者、标签…"
            />
          </div>
          <Icon icon={RefreshCw} label="刷新书库" onClick={() => void refresh()} />
          {importButton}
        </header>
        <div className="contents">
          {offline && <div className="banner">当前离线，仅显示保存在设备上的图书。联网后将同步进度和笔记。</div>}
          {saving && <div className="banner">正在处理离线副本 {saving}</div>}
          {uploading && (
            <div className="banner import-progress">
              <span role="status">正在导入 {uploading.label}</span>
              <strong>{uploading.fraction < 1 ? `上传 ${percent(uploading.fraction)}` : '服务端处理中'}</strong>
              <progress aria-label="图书导入进度" value={uploading.fraction < 1 ? uploading.fraction : undefined} />
            </div>
          )}
          {ready && home && !!books.length && (
            <section className="hero">
              {recent ? (
                <>
                  <button className="hero-cover" onClick={() => read(recent)}>
                    <Cover book={recent} />
                  </button>
                  <div className="hero-copy">
                    <span>继续阅读</span>
                    <h1>{recent.title}</h1>
                    <p>
                      {recent.author || '佚名'} · {percent(recent.progress.fraction)}
                    </p>
                    <button onClick={() => read(recent)}>
                      接着读
                      <ArrowRight />
                    </button>
                  </div>
                </>
              ) : (
                <div className="hero-copy">
                  <span>阅读时光</span>
                  <h1>今天，想读哪一本？</h1>
                  <p>从书库里选一本，开始阅读。</p>
                </div>
              )}
              <img className="scene" src="/shelf.svg" alt="" />
            </section>
          )}
          <div className="toolbar">
            <h1>{title}</h1>
            {tab < 5 && (
              <>
                <small>{visible.length} 本</small>
                <div className="tools">
                  <select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value)}>
                    {['最近入库', '最近阅读', '书名', '评分', '阅读进度'].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                  <Icon
                    icon={SlidersHorizontal}
                    label="筛选"
                    active={filter || !!format || !!tag}
                    onClick={() => setFilter(!filter)}
                  />
                  <Icon
                    icon={rows ? LayoutGrid : List}
                    label={rows ? '网格视图' : '列表视图'}
                    onClick={() => {
                      localStorage.setItem('layout', rows ? 'grid' : 'rows')
                      setRows(!rows)
                    }}
                  />
                </div>
              </>
            )}
          </div>
          {tab === 4 && (
            <div className="filters">
              <small>{usage}</small>
              <button className="soft" onClick={() => setSelected(visible.map((b) => b.id))}>
                管理离线副本
              </button>
            </div>
          )}
          {filter && tab < 5 && (
            <div className="filters">
              <select aria-label="格式" value={format} onChange={(e) => setFormat(e.target.value)}>
                <option value="">全部格式</option>
                {formats.map((f) => (
                  <option key={f} value={f}>
                    {f.toUpperCase()}
                  </option>
                ))}
              </select>
              <select aria-label="标签" value={tag} onChange={(e) => setTag(e.target.value)}>
                <option value="">全部标签</option>
                {tags.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <button
                className="soft"
                onClick={() => {
                  setSelected([])
                  setGroupName(shelf)
                }}
              >
                批量加入书架 / 离线管理
              </button>
            </div>
          )}
          {selected && (
            <div className="filters bulk">
              <input
                placeholder="输入新书架名或已有书架名"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
              />
              <button className="primary" onClick={bulk}>
                加入 · {selected.length}
              </button>
              <button className="soft" onClick={() => setSelected(visible.map((b) => b.id))}>
                全选当前
              </button>
              <button
                className="soft"
                disabled={!selected.length || !!saving || offline}
                onClick={() => offlineBatch(false)}
              >
                批量离线
              </button>
              <button className="soft" disabled={!selected.length || !!saving} onClick={() => offlineBatch(true)}>
                移除副本
              </button>
              <Icon icon={X} label="取消" onClick={() => setSelected(null)} />
            </div>
          )}
          {!ready ? (
            <p className="hint">正在加载书库…</p>
          ) : tab === 6 ? (
            <AllNotes books={books} user={user} offline={offline} notify={notify} open={read} />
          ) : tab === 5 ? (
            <Statistics library={library} />
          ) : !visible.length ? (
            <section className="empty">
              {!books.length ? (
                <>
                  <div className="empty-art">
                    <img src="/shelf.svg" alt="" />
                  </div>
                  <h2>{offline ? '暂无离线图书' : '从第一本书开始'}</h2>
                  <p>{offline ? '联网后，在图书详情中选择「保存到设备」。' : '拖入文件，或一次选择多本图书。'}</p>
                  {!offline && importButton}
                  <small>{formats.join(' · ').toUpperCase()}</small>
                </>
              ) : (
                <>
                  <BookOpen />
                  <h2>这里还没有图书</h2>
                  <button className="soft" onClick={() => selectTab(0)}>
                    查看全部图书
                  </button>
                </>
              )}
            </section>
          ) : (
            <section className={`books ${rows ? 'rows' : ''}`}>
              {visible.map((b) => (
                <article key={b.id} className={selected?.includes(b.id) ? 'picked' : ''}>
                  <button className="book-main" onClick={() => read(b)} title={b.title}>
                    <div className="book-cover">
                      <Cover book={b} />
                      {b.favorite && (
                        <span className="heart">
                          <Heart size={13} fill="currentColor" />
                        </span>
                      )}
                      {selected?.includes(b.id) && (
                        <span className="picked-check">
                          <Check />
                        </span>
                      )}
                      {b.last_read && (
                        <div className="track">
                          <div style={{ width: percent(b.progress.fraction) }} />
                        </div>
                      )}
                    </div>
                    <div className="book-meta">
                      <b>{b.title}</b>
                      <span>{b.author || '佚名'}</span>
                      <small>
                        {b.format.toUpperCase()} {cached.includes(b.id) && <CloudDownload size={14} />}{' '}
                        {b.finished ? ' · 已读完' : b.last_read && ` · ${percent(b.progress.fraction)}`}
                      </small>
                    </div>
                  </button>
                  {!selected && (
                    <Icon icon={Ellipsis} label={`详情：${b.title}`} onClick={() => setDetail(b.id)} />
                  )}
                </article>
              ))}
            </section>
          )}
        </div>
      </main>
      {chosen && (
        <Details
          key={chosen.id}
          book={chosen}
          shelves={shelves}
          close={() => setDetail('')}
          read={() => read(chosen)}
          save={save}
          cached={cached.includes(chosen.id)}
          cache={async () => {
            if (cached.includes(chosen.id)) {
              await syncMarks(chosen)
              await uncache(chosen.id)
            } else await cacheBook(chosen, user)
            await refresh()
            notify(cached.includes(chosen.id) ? '已移除副本' : '可在本机离线阅读')
          }}
          remove={async () => {
            if (pending(chosen) || (await copies(user)).find((c) => c.book.id === chosen.id)?.changes?.length)
              throw new Error('请先同步进度与标注')
            await request(bookURL(chosen), 'DELETE')
            await uncache(chosen.id)
            clearProgress(chosen.id)
            setDetail('')
            await refresh()
            notify('已删除图书')
          }}
        />
      )}
      {account && <Account user={user} close={() => setAccount(false)} logout={logout} notify={notify} />}
      {!!errors.length && (
        <Modal title="以下文件处理失败" close={() => setErrors([])}>
          {errors.map((e, i) => (
            <p className="error" key={i}>
              {e}
            </p>
          ))}
        </Modal>
      )}
      {conflict && (
        <Modal title="选择阅读进度" close={() => setConflict(undefined)}>
          <div className="stack">
            <p>《{conflict.title}》在其他设备上有新进度。选择要保留的位置。</p>
            {[false, true].map((local) => {
              const pos = local ? pending(conflict)?.progress : conflict.progress
              return (
                <button
                  key={String(local)}
                  className={local ? 'soft' : 'primary'}
                  onClick={() => {
                    resolveConflict(conflict, local)
                    setConflict(undefined)
                    void refresh()
                  }}
                >
                  {local ? '本机' : '云端'} · {pos?.chapter} {percent(pos?.fraction || 0)}
                </button>
              )
            })}
          </div>
        </Modal>
      )}
    </div>
  )
}
