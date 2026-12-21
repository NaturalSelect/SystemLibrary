import { useState } from 'react'
import { Bookmark, Check, Download, Pencil, Trash2 } from 'lucide-react'
import { type Book, type Mark, percent } from '../data'
import { Icon, Modal } from '../ui'
import type { MarkStyle } from './engine'
import { styles, exportNotes, importNotes, markKind, matches } from './notesIO'

export function MarkStyles({ style, change }: { style: MarkStyle; change: (s: MarkStyle) => void }) {
  return (
    <div className="row">
      {(Object.keys(styles) as (keyof typeof styles)[]).map((key) => (
        <button
          key={key}
          type="button"
          className={style === key ? 'selected' : ''}
          aria-pressed={style === key}
          onClick={() => change(key)}
        >
          {styles[key]}
        </button>
      ))}
    </div>
  )
}

export const colors = ['#f4bd30', '#69c4a0', '#71b7ef', '#ed8f93', '#ae91ec']
export function NoteEditor({
  mark,
  save,
  close,
}: {
  mark: Mark
  save: (m: Mark) => Promise<void>
  close: () => void
}) {
  const [note, setNote] = useState(mark.note)
  const [color, setColor] = useState(mark.color)
  const [style, setStyle] = useState<MarkStyle>(mark.style ?? 'highlight')
  const [tags, setTags] = useState(mark.tags?.join('，') ?? '')
  const [error, setError] = useState('')
  return (
    <Modal title={mark.quote ? '摘录与想法' : markKind(mark) + '备注'} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          save({
            ...mark,
            color,
            note,
            style,
            tags: [
              ...new Set(
                tags
                  .split(/[,，、]/)
                  .map((t) => t.trim())
                  .filter(Boolean),
              ),
            ],
          })
            .then(close)
            .catch((e) => setError(e.message))
        }}
      >
        <blockquote style={{ borderColor: color }}>{mark.quote || mark.chapter}</blockquote>
        <div className="row">
          {colors.map((c) => (
            <button
              type="button"
              key={c}
              aria-label={`标注 ${c}`}
              className="swatch"
              style={{ background: c }}
              onClick={() => setColor(c)}
            >
              {c === color && <Check size={16} />}
            </button>
          ))}
        </div>
        {mark.quote && <MarkStyles style={style} change={setStyle} />}
        <input
          aria-label="笔记标签"
          placeholder="笔记标签，用逗号分隔"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
        <textarea
          rows={4}
          autoFocus
          placeholder="写下此刻的想法…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {error && <div className="error">{error}</div>}
        <button className="primary">保存标注</button>
      </form>
    </Modal>
  )
}
export function Notes({
  book,
  marks,
  go,
  add,
  edit,
  remove,
}: {
  book: Book
  marks: Mark[]
  go: (target: string) => void
  add: (mark: Mark) => Promise<void>
  edit: (mark: Mark) => void
  remove: (mark: Mark) => void
}) {
  const [filter, setFilter] = useState('全部')
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState('md')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const filtered = marks.filter((m) => (filter === '全部' || markKind(m) === filter) && matches(m, query))
  async function load(file: File) {
    setBusy(true)
    let count = 0
    try {
      const fresh = await importNotes(file, book, marks)
      for (const m of fresh) {
        await add(m)
        count++
      }
      setStatus(`已导入 ${count} 条，重复项已跳过`)
    } catch (e) {
      setStatus(`已导入 ${count} 条。${e instanceof Error ? e.message : '文件无效'}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="row">
        <div className="segmented">
          {['全部', '书签', '摘录', '手绘'].map((f) => (
            <button key={f} className={filter === f ? 'selected' : ''} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
      </div>
      <input
        className="query"
        placeholder="搜索笔记、标签和正文"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="row">
        <select aria-label="笔记导出格式" value={format} onChange={(e) => setFormat(e.target.value)}>
          {['md', 'txt', 'json', 'csv'].map((f) => (
            <option key={f} value={f}>
              {f.toUpperCase()}
            </option>
          ))}
        </select>
        <Icon
          icon={Download}
          label="导出笔记"
          disabled={!marks.length}
          onClick={() => exportNotes(book, marks, format)}
        />
        <label className="soft">
          导入笔记
          <input
            type="file"
            hidden
            accept=".json,.csv"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void load(file)
              e.target.value = ''
            }}
          />
        </label>
      </div>
      <small>{status || '可导入本书的 JSON 或 CSV 笔记'}</small>
      {!filtered.length && <p className="hint">点书签收藏当前页，或选中文字添加摘录。</p>}
      {filtered.map((m) => (
        <div className="note" key={m.id} style={{ borderColor: m.color }}>
          <button className="note-text" onClick={() => go(m.locator)}>
            <small>
              {markKind(m) === '书签' && <Bookmark size={14} />} {m.chapter} · {percent(m.fraction)} ·{' '}
              {markKind(m)} {m.tags?.map((t) => '#' + t).join(' ')}
            </small>
            {m.quote && <p>{m.quote}</p>}
            {m.note && <strong>{m.note}</strong>}
          </button>
          <div className="row">
            <Icon icon={Pencil} label="编辑标注" onClick={() => edit(m)} />
            <Icon
              icon={Trash2}
              label="删除标注"
              onClick={() => {
                if (confirm('删除这条标注？')) remove(m)
              }}
            />
          </div>
        </div>
      ))}
    </>
  )
}
