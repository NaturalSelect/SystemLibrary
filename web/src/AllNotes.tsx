import { useEffect, useState } from 'react'
import {
  get,
  copies,
  message,
  updateCopy,
  writeMark,
  getMarks,
  percent,
  type Book,
  type Mark,
  type Notice,
  type User,
} from './data'
import { NoteEditor } from './reader/Notes'
import { inkPage } from './reader/Ink'
import { matches, markKind } from './reader/notesIO'

type Entry = Mark & { book: string }
export function AllNotes({
  books,
  user,
  offline,
  notify,
  open,
}: {
  books: Book[]
  user: User
  offline: boolean
  notify: Notice
  open: (b: Book, locator: string) => void
}) {
  const [marks, setMarks] = useState<Entry[]>([])
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Entry>()
  const byId = new Map(books.map((b) => [b.id, b]))
  useEffect(() => {
    let disposed = false
    const load = offline
      ? copies(user).then((files) => files.flatMap((f) => f.marks.map((m) => ({ ...m, book: f.book.id }))))
      : get<Entry[]>('/api/marks')
    load
      .then((data) => {
        if (!disposed) setMarks(data)
      })
      .catch((e) => notify(message(e)))
    return () => {
      disposed = true
    }
  }, [books, offline])
  async function change(mark: Entry, remove = false) {
    const book = byId.get(mark.book)!
    const synced = await writeMark(book, mark, remove)
    setMarks((prev) => [...(remove ? [] : [mark]), ...prev.filter((m) => m.id !== mark.id)])
    if (synced) await updateCopy(book, await getMarks(book))
    notify(synced ? '笔记已更新' : '已保存到本机')
  }
  const filtered = marks.filter(
    (m) =>
      byId.has(m.book) &&
      (matches(m, query) || byId.get(m.book)!.title.toLowerCase().includes(query.toLowerCase())),
  )
  return (
    <section className="stack all-notes">
      <input
        type="search"
        aria-label="搜索全部笔记"
        placeholder="搜索书名、笔记、摘录和标签"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <small>{filtered.length} 条笔记与书签</small>
      {filtered.map((m) => {
        const book = byId.get(m.book)!
        return (
          <article key={m.id} style={{ borderLeft: `4px solid ${m.color}` }}>
            <button onClick={() => open(book, inkPage(m.locator))}>
              <b>{book.title}</b> · {m.chapter} · {percent(m.fraction)} · {markKind(m)}
              <p>{m.quote}</p>
              {m.note}
              <p>{m.tags?.map((t) => '#' + t).join(' ')}</p>
            </button>
            <div className="row">
              <button className="soft" onClick={() => setEditing(m)}>
                编辑标注
              </button>
              <button
                className="soft"
                onClick={() => {
                  if (confirm('删除这条标注？')) void change(m, true).catch((e) => notify(message(e)))
                }}
              >
                删除标注
              </button>
            </div>
          </article>
        )
      })}
      {editing && (
        <NoteEditor
          mark={editing}
          close={() => setEditing(undefined)}
          save={(m) => change({ ...m, book: editing.book })}
        />
      )}
    </section>
  )
}
