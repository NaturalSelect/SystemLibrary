import { useState } from 'react'
import { Bookmark, Check, Download, Pencil, Trash2 } from 'lucide-react'
import { type Book, type Mark, percent } from '../data'
import { Icon, Modal, saveText } from '../ui'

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
  const [error, setError] = useState('')
  return (
    <Modal title={mark.quote ? '摘录与想法' : '书签备注'} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          save({ ...mark, color, note })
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
  edit,
  remove,
}: {
  book: Book
  marks: Mark[]
  go: (target: string) => void
  edit: (mark: Mark) => void
  remove: (mark: Mark) => void
}) {
  const [filter, setFilter] = useState('全部')
  const filtered = marks.filter((m) => filter === '全部' || (filter === '书签' ? !m.quote : m.quote))
  const download = () =>
    saveText(
      `${book.title} · 阅读笔记.md`,
      `# ${book.title}\n\n` +
        marks
          .map(
            (m) =>
              `## ${m.chapter} · ${percent(m.fraction)}\n\n${m.quote ? '> ' + m.quote.replaceAll('\n', '\n> ') : '书签'}\n\n${m.note}`,
          )
          .join('\n\n'),
    )
  return (
    <>
      <div className="row">
        <div className="segmented">
          {['全部', '书签', '摘录'].map((f) => (
            <button key={f} className={filter === f ? 'selected' : ''} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <Icon icon={Download} label="导出笔记" disabled={!marks.length} onClick={download} />
      </div>
      {!filtered.length && <p className="hint">点书签收藏当前页，或选中文字添加摘录。</p>}
      {filtered.map((m) => (
        <div className="note" key={m.id} style={{ borderColor: m.color }}>
          <button className="note-text" onClick={() => go(m.locator)}>
            <small>
              {!m.quote && <Bookmark size={14} />} {m.chapter} · {percent(m.fraction)}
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
