import { useState, type FormEvent } from 'react'
import {
  BookOpen,
  Check,
  CloudDownload,
  Download,
  Heart,
  ImagePlus,
  LogOut,
  Pencil,
  Star,
  Trash2,
  UserPlus,
} from 'lucide-react'
import { bookURL, coverURL, duration, message, percent, request, type Book, type Notice, type User } from './data'
import { Modal } from './ui'

export function Cover({ book }: { book: Book }) {
  const [failed, setFailed] = useState(false)
  const palette = ['#24534c', '#9a5c46', '#435a72', '#746852', '#53634d', '#685469']
  const color = palette[parseInt(book.id.slice(-2), 16) % palette.length]
  return (
    <div className="cover" style={{ backgroundColor: color }}>
      {book.cover_version && !failed ? (
        <img src={coverURL(book)} alt="" onError={() => setFailed(true)} loading="lazy" />
      ) : (
        <>
          <span className="cover-ornament">✳</span>
          <b>{book.title}</b>
          <small>{book.author || book.format.toUpperCase()}</small>
        </>
      )}
    </div>
  )
}
const split = (s: string) => [
  ...new Set(
    s
      .split(/[,，、]/)
      .map((v) => v.trim())
      .filter(Boolean),
  ),
]
export function Details({
  book,
  close,
  read,
  save,
  remove,
  cached,
  cache,
  shelves,
}: {
  book: Book
  close: () => void
  read: () => void
  save: (b: Book) => Promise<void>
  remove: () => Promise<void>
  cached: boolean
  cache: () => Promise<void>
  shelves: string[]
}) {
  const [edit, setEdit] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [rating, setRating] = useState(book.rating)
  const [groups, setGroups] = useState(book.shelves.join('，'))
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fields = new FormData(e.currentTarget)
    const image = fields.get('cover') as File
    fields.delete('cover')
    void run(async () => {
      if (image.size) await request(`${bookURL(book)}/cover`, 'PUT', image)
      await save({
        ...book,
        ...Object.fromEntries(fields),
        rating,
        shelves: split(groups),
        tags: split(String(fields.get('tags'))),
      })
      close()
    })
  }
  return (
    <Modal title={edit ? '编辑图书' : '图书详情'} close={close} wide>
      {error && <p className="error">{error}</p>}
      {edit ? (
        <form className="book-form" onSubmit={submit}>
          <label className="full">
            书名
            <input name="title" required defaultValue={book.title} />
          </label>
          <label>
            作者
            <input name="author" defaultValue={book.author} />
          </label>
          <label>
            出版社
            <input name="publisher" defaultValue={book.publisher} />
          </label>
          <label>
            语言
            <input name="language" defaultValue={book.language} />
          </label>
          <label>
            ISBN
            <input name="isbn" defaultValue={book.isbn} />
          </label>
          <label className="full">
            书架
            <input
              value={groups}
              onChange={(e) => setGroups(e.target.value)}
              placeholder="输入名称新建，多个书架用逗号隔开"
            />
          </label>
          {!!shelves.length && (
            <div className="chips full">
              {shelves.map((s) => (
                <button
                  type="button"
                  key={s}
                  className={split(groups).includes(s) ? 'chosen' : ''}
                  onClick={() => {
                    const list = split(groups)
                    setGroups((list.includes(s) ? list.filter((i) => i !== s) : [...list, s]).join('，'))
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          <label className="full">
            标签
            <input name="tags" placeholder="多个标签用逗号隔开" defaultValue={book.tags.join('，')} />
          </label>
          <label className="full">
            简介
            <textarea rows={3} name="description" defaultValue={book.description} />
          </label>
          <label className="full">
            <ImagePlus size={15} /> 更换封面
            <input name="cover" type="file" accept="image/png,image/jpeg,image/webp" />
          </label>
          <div className="stars">
            {[1, 2, 3, 4, 5].map((i) => (
              <button key={i} type="button" aria-label={`${i} 星`} onClick={() => setRating(i === rating ? 0 : i)}>
                <Star fill={i <= rating ? 'currentColor' : 'none'} />
              </button>
            ))}
          </div>
          <button className="primary" disabled={busy}>
            保存修改
          </button>
        </form>
      ) : (
        <div className="stack">
          <div className="detail-top">
            <Cover book={book} />
            <div>
              <small>
                {book.format.toUpperCase()} · {(book.size / 1048576).toFixed(2)} MB
              </small>
              <h2>{book.title}</h2>
              <p>{book.author || '佚名'}</p>
              <div className="stars">{book.rating > 0 && '★'.repeat(book.rating)}</div>
              <p>
                {book.finished ? '已读完' : book.last_read ? `已读 ${percent(book.progress.fraction)}` : '未读'} ·{' '}
                {duration(book.seconds)}
              </p>
              <button className="primary" onClick={read}>
                <BookOpen />
                阅读
              </button>
            </div>
          </div>
          <div className="chips">
            {[...book.shelves, ...book.tags].map((s, i) => (
              <span key={i}>{s}</span>
            ))}
          </div>
          <div className="description">{book.description || '暂无简介'}</div>
          <small>
            {[book.publisher, book.language, book.isbn && `ISBN ${book.isbn}`, book.filename]
              .filter(Boolean)
              .join(' · ')}
          </small>
          <div className="detail-actions">
            <button onClick={() => setEdit(true)}>
              <Pencil />
              编辑图书
            </button>
            <button disabled={busy} onClick={() => run(() => save({ ...book, favorite: !book.favorite }))}>
              <Heart fill={book.favorite ? 'currentColor' : 'none'} />
              {book.favorite ? '取消收藏' : '收藏'}
            </button>
            <button disabled={busy} onClick={() => run(() => save({ ...book, finished: !book.finished }))}>
              <Check />
              {book.finished ? '标为在读' : '标为已读'}
            </button>
            <a href={`${bookURL(book)}/file`} download>
              <Download />
              下载原书
            </a>
            <button disabled={busy} onClick={() => run(cache)}>
              <CloudDownload />
              {cached ? '移除离线副本' : '保存到设备'}
            </button>
            <button
              disabled={busy}
              className="danger"
              onClick={() => {
                if (confirm(`永久删除《${book.title}》及所有笔记和进度？`)) void run(remove)
              }}
            >
              <Trash2 />
              删除
            </button>
          </div>
          <small>离线副本保留在本机浏览器，退出登录时清除。请仅在私人设备上使用。</small>
        </div>
      )}
    </Modal>
  )
}
export function Account({
  user,
  close,
  logout,
  notify,
}: {
  user: User
  close: () => void
  logout: () => Promise<void>
  notify: Notice
}) {
  const [add, setAdd] = useState(false)
  const [error, setError] = useState('')
  return (
    <Modal title={user.name} close={close}>
      <form
        className="stack"
        key={String(add)}
        onSubmit={async (e) => {
          e.preventDefault()
          const fields = Object.fromEntries(new FormData(e.currentTarget))
          try {
            await request(add ? '/api/users' : '/api/password', add ? 'POST' : 'PUT', fields)
            close()
            notify(add ? '用户已创建' : '密码已修改，其他设备需要重新登录')
          } catch (e) {
            setError(message(e))
          }
        }}
      >
        {user.admin && (
          <div className="segmented">
            <button
              type="button"
              className={!add ? 'selected' : ''}
              onClick={() => {
                setAdd(false)
                setError('')
              }}
            >
              修改密码
            </button>
            <button
              type="button"
              className={add ? 'selected' : ''}
              onClick={() => {
                setAdd(true)
                setError('')
              }}
            >
              <UserPlus size={15} /> 添加用户
            </button>
          </div>
        )}
        {add ? (
          <>
            <small>新用户拥有独立书库，不能查看你的图书。</small>
            <label>
              用户名
              <input name="name" required autoComplete="off" />
            </label>
          </>
        ) : (
          <label>
            当前密码
            <input name="current" type="password" required autoComplete="current-password" />
          </label>
        )}
        <label>
          新密码
          <input
            name="password"
            type="password"
            placeholder="至少 10 个字符"
            required
            minLength={10}
            autoComplete="new-password"
          />
        </label>
        {error && <span className="error">{error}</span>}
        <button className="primary">{add ? '创建账户' : '修改密码'}</button>
        <button type="button" className="soft" onClick={() => logout().catch((e) => setError(message(e)))}>
          <LogOut />
          退出登录
        </button>
        <small>
          SystemLibrary © 2026 NaturalSelect · 不提供担保
          <br />
          可按 <a href="/LICENSE" target="_blank" rel="[~1Pl8jU1zZeR6J7VTS1QQah4ZcNu_MHUXhWr5xr]">AGPLNC-1.0</a> 再分发 ·{' '}
          <a href="/NOTICE" target="_blank" rel="[~1Pl8jU1zZeR6J7VTS1QQah4ZcNu_MHUXhWr5xr]">归属声明</a> ·{' '}
          <a href="https://github.com/NaturalSelect/SystemLibrary" target="_blank" rel="[~1Pl8jU1zZeR6J7VTS1QQah4ZcNu_MHUXhWr5xr]">项目源码</a>
        </small>
      </form>
    </Modal>
  )
}
