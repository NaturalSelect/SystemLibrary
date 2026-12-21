import { openDB } from 'idb'
import type { Highlight, Position, Preferences } from './reader/engine'

export type User = { id: string; name: string; admin: boolean; preferences: Partial<Preferences> }
export type Book = {
  id: string
  title: string
  author: string
  description: string
  filename: string
  format: string
  language: string
  isbn: string
  publisher: string
  tags: string[]
  shelves: string[]
  size: number
  rating: number
  favorite: boolean
  finished: boolean
  cover_version: number
  created: string
  last_read: string | null
  seconds: number
  progress: Position
  revision: string
}
export type Library = { books: Book[]; days: Record<string, number> }
export type Mark = Highlight & { id: string; fraction: number; chapter: string; note: string; tags?: string[] }
export type Notice = (message: string) => void
const documents = ['docx', 'pptx', 'rtf', 'html', 'htm', 'xhtml']
const comics = ['cbz', 'cbr', 'cb7', 'cbt']
export const formats = [
  'epub',
  'pdf',
  'txt',
  'mobi',
  'azw',
  'azw3',
  'fb2',
  'md',
  'djvu',
  'djv',
  ...documents,
  ...comics,
]
export const isComic = (format: string) => comics.includes(format)
export const isFixed = (format: string) => isComic(format) || ['pdf', 'djvu', 'djv'].includes(format)
export const dateKey = (date = new Date()) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
export const percent = (fraction: number) => `${fraction >= 0.999999 ? 100 : Math.floor((fraction || 0) * 100)}%`
export const duration = (seconds: number) =>
  seconds < 60
    ? `${seconds} 秒`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} 分钟`
      : `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds / 60) % 60} 分钟`
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
export const bookURL = (b: Book) => `/api/books/${b.id}`
export const coverURL = (b: Book) => `${bookURL(b)}/cover?v=${b.cover_version}`
export function message(e: unknown) {
  return e instanceof TypeError ? '网络连接不可用，请稍后重试' : e instanceof Error ? e.message : String(e)
}
export class HttpError extends Error {
  constructor(
    readonly status: number,
    text: string,
  ) {
    super(text)
  }
}
function requestError(url: string, status: number, text: string) {
  if (status === 401 && url !== '/api/session') window.dispatchEvent(new Event('expired'))
  return new HttpError(status, text.trim() || '请求失败')
}
export function uploadBook(file: File, onProgress: (fraction: number) => void) {
  const url = `/api/books?name=${encodeURIComponent(file.name)}`
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.upload.onprogress = ({ loaded, total }) => {
      if (total && loaded < total) onProgress(loaded / total)
    }
    xhr.upload.onload = () => onProgress(1)
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(requestError(url, xhr.status, xhr.responseText))
    }
    xhr.onerror = xhr.onabort = () => reject(new TypeError())
    xhr.send(file)
  })
}
export async function request(url: string, method = 'GET', body?: unknown) {
  const binary = body instanceof File
  const response = await fetch(url, {
    method,
    headers: binary ? {} : { 'Content-Type': 'application/json' },
    body: binary ? body : JSON.stringify(body),
    keepalive: method === 'PUT' && !binary && url.endsWith('/progress'),
  })
  if (!response.ok) throw requestError(url, response.status, await response.text())
  return response
}
export async function get<T>(url: string): Promise<T> {
  return (await request(url)).json()
}

const db = openDB('shiyereader', 1, {
  upgrade(db) {
    db.createObjectStore('files')
  },
})
type Mutation = { mark: Mark; remove: boolean; revision: string }
type Copy = { file: File; book: Book; owner: string; marks: Mark[]; changes?: Mutation[] }
export async function copies(user: User): Promise<Copy[]> {
  return (await (await db).getAll('files')).filter((item) => item.owner === user.id)
}
export async function getFile(book: Book) {
  const copy: Copy | undefined = await (await db).get('files', book.id)
  if (copy) return copy.file
  const { format } = book
  const document = documents.includes(format)
  const convert = document || (isComic(format) && format !== 'cbz')
  const blob = await (await request(`${bookURL(book)}/${convert ? 'rendition' : 'file'}`)).blob()
  return new File([blob], `book.${convert ? (document ? 'html' : 'cbz') : format}`)
}
export async function cacheBook(book: Book, user: User) {
  const [file, marks] = await Promise.all([getFile(book), get<Mark[]>(`${bookURL(book)}/marks`)])
  const tx = (await db).transaction('files', 'readwrite')
  const current: Copy | undefined = await tx.store.get(book.id)
  if (!current) await tx.store.add({ file, marks, book, owner: user.id }, book.id)
  await tx.done
  localStorage.setItem('offline', JSON.stringify(user))
}
export async function uncache(id: string) {
  const tx = (await db).transaction('files', 'readwrite')
  const copy: Copy | undefined = await tx.store.get(id)
  if (copy?.changes?.length || queue(id).length) throw new Error('有未同步的阅读数据，请同步后再移除离线副本')
  await tx.store.delete(id)
  await tx.done
}
export async function forget() {
  localStorage.removeItem('offline')
  await (await db).clear('files')
}
export async function updateCopy(book: Book, marks?: Mark[]) {
  const tx = (await db).transaction('files', 'readwrite')
  const copy: Copy | undefined = await tx.store.get(book.id)
  if (copy) await tx.store.put({ ...copy, book, marks: marks ?? copy.marks }, book.id)
  await tx.done
}
function sendMark(book: Book, mark: Mark, remove: boolean) {
  return request(`${bookURL(book)}/marks/${mark.id}`, remove ? 'DELETE' : 'PUT', remove ? undefined : mark)
}
export async function syncMarks(book: Book) {
  const storage = await db
  const copy: Copy | undefined = await storage.get('files', book.id)
  if (!copy?.changes?.length) return
  for (const { mark, remove } of copy.changes) await sendMark(book, mark, remove)
  const sent = new Set(copy.changes.map((m) => m.revision))
  const tx = storage.transaction('files', 'readwrite')
  const latest: Copy | undefined = await tx.store.get(book.id)
  if (latest) {
    latest.changes = latest.changes?.filter((m) => !sent.has(m.revision))
    await tx.store.put(latest, book.id)
  }
  await tx.done
}
export function applyMark(marks: Mark[], mark: Mark, remove: boolean) {
  const others = marks.filter((m) => m.id !== mark.id)
  return remove ? others : [mark, ...others]
}
export async function writeMark(book: Book, mark: Mark, remove: boolean) {
  try {
    await syncMarks(book)
    await sendMark(book, mark, remove)
    return true
  } catch (e) {
    if (!(e instanceof TypeError)) throw e
    const tx = (await db).transaction('files', 'readwrite')
    const copy: Copy | undefined = await tx.store.get(book.id)
    if (!copy) throw new Error('本书没有离线副本，请联网后再添加标注')
    copy.marks = applyMark(copy.marks, mark, remove)
    copy.changes = [
      ...(copy.changes ?? []).filter((m) => m.mark.id !== mark.id),
      { mark, remove, revision: uid() },
    ]
    await tx.store.put(copy, book.id)
    await tx.done
    return false
  }
}
export async function getMarks(book: Book) {
  try {
    await syncMarks(book)
    return await get<Mark[]>(`${bookURL(book)}/marks`)
  } catch (e) {
    if (e instanceof TypeError) {
      const copy: Copy | undefined = await (await db).get('files', book.id)
      if (copy) return copy.marks
    }
    throw e
  }
}

type Pending = { progress: Position; revision: string; base: string; seconds: number; day: string }
const key = (id: string) => `progress:${id}`
function queue(id: string): Pending[] {
  return JSON.parse(localStorage.getItem(key(id)) || '[]')
}
export function pending(book: Book) {
  return queue(book.id).at(-1)
}
export function record(book: Book, progress: Position, seconds: number) {
  const updates = queue(book.id)
  const day = dateKey()
  const last = updates.at(-1)
  const revision = uid()
  // NOTE: The first update may already be in flight. Only combine unsent positions.
  if (updates.length > 1 && last?.day === day && last.seconds + seconds < 86400) {
    Object.assign(last, { progress, revision, seconds: last.seconds + seconds })
  } else updates.push({ progress, revision, base: last?.revision ?? book.revision, seconds, day })
  localStorage.setItem(key(book.id), JSON.stringify(updates))
  book.revision = revision
  book.progress = progress
  book.last_read = new Date().toISOString()
  book.seconds += seconds
}
export function clearProgress(id: string) {
  localStorage.removeItem(key(id))
}
const sending = new Map<string, Promise<void>>()
export function sync(book: Book) {
  const current = sending.get(book.id)
  if (current) return current
  const task = sendQueue(book).finally(() => sending.delete(book.id))
  sending.set(book.id, task)
  return task
}
async function sendQueue(book: Book) {
  while (navigator.onLine) {
    const update = queue(book.id)[0]
    if (!update) return
    await request(`${bookURL(book)}/progress`, 'PUT', update)
    const rest = queue(book.id).filter((u) => u.revision !== update.revision)
    if (rest.length) localStorage.setItem(key(book.id), JSON.stringify(rest))
    else clearProgress(book.id)
  }
}
export function resolveConflict(server: Book, keepLocal: boolean) {
  const updates = queue(server.id)
  if (!keepLocal || !updates.length) return clearProgress(server.id)
  updates[0].base = server.revision
  localStorage.setItem(key(server.id), JSON.stringify(updates))
}
