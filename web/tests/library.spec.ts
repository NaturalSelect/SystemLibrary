import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import { PDFDocument } from 'pdf-lib'

const id = randomUUID().slice(0, 8)
const paragraph = 'Along the winding river we found the old library. '.repeat(10)
const title = `River ${id}`
const epub = zipSync({
  mimetype: strToU8('application/epub+zip'),
  'META-INF/container.xml': strToU8(
    '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="text.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  ),
  'text.opf': strToU8(
    `<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>Reading Team</dc:creator><dc:identifier id="id">${id}</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="chap" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chap"/></spine></package>`,
  ),
  'one.xhtml': strToU8(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>River</title></head><body><h1>Chapter One</h1>${`<p>${paragraph}</p>`.repeat(10)}</body></html>`,
  ),
})
const comic = zipSync({
  [`${id}/10.png`]: readFileSync('public/icon-192.png'),
  [`${id}/2.png`]: readFileSync('public/icon-512.png'),
})
const fiction = `<?xml version="1.0" encoding="UTF-8"?><FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"><description><title-info><book-title>Forest ${id}</book-title><lang>en</lang></title-info></description><body><section><title><p>Beginning</p></title><p>${paragraph}</p></section></body></FictionBook>`

function file(name: string, data: Uint8Array | string) {
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) }
}

async function login(page: import('@playwright/test').Page) {
  const errors: Error[] = []
  page.on('pageerror', (e) => {
    errors.push(e)
    console.error(e.stack)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) console.error(msg.text())
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const open = async (name: string) => {
    await page.locator('.book-main').filter({ hasText: name }).click()
    await expect(page.locator('.read-bottom')).toBeVisible({ timeout: 10000 })
    await expect(button('添加书签').or(button('移除书签'))).toBeEnabled()
  }
  const exit = async () => {
    await button('返回书库').click()
    await expect(page.locator('.books')).toBeVisible()
  }
  await page.goto('/')
  await page.getByPlaceholder('输入用户名').fill('admin')
  await page.getByPlaceholder('输入密码').fill(process.env.ADMIN_PASSWORD!)
  await button('进入书库').click()
  return { button, open, exit, errors }
}

test('desktop imports EPUB, text, Markdown and FB2 and resumes offline on mobile', async ({ page, context }) => {
  const { button, open, exit, errors } = await login(page)
  await page
    .locator('input[type=file]')
    .setInputFiles([
      file(
        `Read-${id}.txt`,
        `第一章 开始\n${(paragraph + '\n').repeat(20)}\n第二章 远方\nA single lighthouse. ${id}`,
      ),
      file('test.epub', epub),
      file('notes.md', `# Markdown ${id}\n\n**The river.**`),
      file('forest.fb2', fiction),
    ])
  await expect(page.locator('.book-main').filter({ hasText: id })).toHaveCount(4)
  await open(title)
  await expect.poll(() => page.frames().length).toBeGreaterThan(1)
  await button('下一页').click()
  await expect(page.locator('.running-foot')).toContainText('2 /')
  await exit()
  for (const name of ['Markdown ', 'Forest ']) {
    await open(name + id)
    await exit()
  }
  await resume(page, context, { button, open, exit, errors })
})

function kindleIndex(name: string, tags: number[][]) {
  const index = Buffer.alloc(192)
  index.write('INDX')
  index.writeUInt32BE(192, 4)
  index.writeUInt32BE(1, 24)
  index.writeUInt32BE(65001, 28)
  const schema = Buffer.alloc(12 + 4 * (tags.length + 1))
  schema.write('TAGX')
  schema.writeUInt32BE(schema.length, 4)
  schema.writeUInt32BE(1, 8)
  schema[schema.length - 1] = 1
  const row = [name.length, ...Buffer.from(name), (1 << tags.length) - 1]
  tags.forEach(([tag, ...values], i) => {
    schema.set([tag, values.length, 1 << i, 0], 12 + i * 4)
    row.push(...values.map((n) => n | 128))
  })
  const page = Buffer.from(index)
  page.writeUInt32BE(192 + row.length, 20)
  return [
    Buffer.concat([index, schema]),
    Buffer.concat([page, Buffer.from(row), Buffer.from('IDXT'), Buffer.from([0, 192])]),
  ]
}

function palmBook(title: string, kf8: boolean) {
  const skeleton = '<html xmlns="http://www.w3.org/1999/xhtml"><head/><body></body></html>'
  const fragment = `<p>${title}</p>`
  const content = Buffer.from(
    kf8 ? skeleton + fragment : `<html><body>${fragment}<mbp:pagebreak/><p>Another page.</p></body></html>`,
  )
  const header = Buffer.alloc(kf8 ? 292 : 248)
  header.writeUInt16BE(1, 0)
  header.writeUInt32BE(content.length, 4)
  header.writeUInt16BE(1, 8)
  header.writeUInt16BE(4096, 10)
  header.write('MOBI', 16)
  header.writeUInt32BE(kf8 ? 264 : 232, 20)
  header.writeUInt32BE(2, 24)
  header.writeUInt32BE(65001, 28)
  header.writeUInt32BE(kf8 ? 8 : 6, 36)
  header.writeUInt32BE(header.length, 84)
  header.writeUInt32BE(title.length, 88)
  header.writeUInt32BE(0xffffffff, 108)
  header.writeUInt32BE(0xffffffff, 244)
  const records = [Buffer.concat([header, Buffer.from(title)]), content]
  if (kf8) {
    const zero = records[0]
    zero.writeUInt32BE(0x40, 128)
    zero.writeUInt32BE(0xffffffff, 192)
    zero.writeUInt32BE(4, 248)
    zero.writeUInt32BE(2, 252)
    zero.writeUInt32BE(0xffffffff, 260)
    zero.write('EXTH', 280)
    zero.writeUInt32BE(12, 284)
    records.push(
      ...kindleIndex('SKEL0000', [
        [1, 1],
        [6, 0, skeleton.length],
      ]),
    )
    records.push(
      ...kindleIndex(String(skeleton.indexOf('</body>')), [
        [2, 0],
        [4, 0],
        [6, 0, fragment.length],
      ]),
    )
  }
  const pdb = Buffer.alloc(80 + records.length * 8)
  pdb.write('BOOKMOBI', 60)
  pdb.writeUInt16BE(records.length, 76)
  let offset = pdb.length
  records.forEach((record, i) => {
    pdb.writeUInt32BE(offset, 78 + 8 * i)
    offset += record.length
  })
  return Buffer.concat([pdb, ...records])
}

test('unencrypted MOBI, AZW and AZW3 files', async ({ page }) => {
  const { open, exit, button, errors } = await login(page)
  const formats = ['mobi', 'azw', 'azw3']
  await page
    .locator('input[type=file]')
    .setInputFiles(formats.map((ext) => file(`palm.${ext}`, palmBook(`${ext}-${id}`, ext === 'azw3'))))
  for (const ext of formats) {
    await open(`${ext}-${id}`)
    await expect(page.frames()[1].locator('body')).toContainText(`${ext}-${id}`)
    if (ext !== 'azw3') await button('下一页').click()
    await expect(page.locator('.running-foot')).toContainText('100%')
    await exit()
  }
  expect(errors).toEqual([])
})

test('PDF search and comic page navigation', async ({ page }) => {
  const { button, open, exit, errors } = await login(page)
  const pdf = await PDFDocument.create()
  for (const text of ['A first page', 'A second page']) pdf.addPage().drawText(`${text} ${id}`, { x: 60, y: 500 })
  await page
    .locator('input[type=file]')
    .setInputFiles([file(`Pages-${id}.pdf`, await pdf.save()), file(`Comic-${id}.cbz`, comic)])
  await open(`Pages-${id}`)
  await expect(page.locator('canvas').first()).toBeVisible()
  const line = page.locator('.fixed-text span').first()
  await expect(line).toContainText('first page')
  await line.evaluate((el) => window.getSelection()!.selectAllChildren(el))
  await button('写想法').click()
  await page.locator('textarea').fill('A note worth saving')
  await button('保存标注').click()
  await expect(page.locator('.fixed-mark').first()).toBeVisible()
  await button('搜索').click()
  await page.getByPlaceholder('搜索全书…').fill('second')
  await page.locator('.entry').filter({ hasText: 'second' }).first().click()
  await expect(page.locator('.running-foot')).toContainText('100%')
  await exit()
  await open(`Comic-${id}`)
  await expect
    .poll(() => page.locator('.fixed-page img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(512)
  await button('下一页').click()
  await expect
    .poll(() => page.locator('.fixed-page img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(192)
  await expect(page.locator('.running-foot')).toContainText('100%')
  await exit()
  expect(errors).toEqual([])
})

test('two independent sessions share highlights and resolve concurrent progress explicitly', async ({
  page,
  browser,
}) => {
  const first = await login(page)
  const title = `Sync-${id}`
  await page
    .locator('input[type=file]')
    .setInputFiles([
      file(
        `${title}.txt`,
        `第一章 海边\nThis sentence is highlighted. ${id}\n第二章 灯塔\nMore words.\n第三章 港口\nThe end.`,
      ),
    ])
  await first.open(title)
  await page.evaluate(() => {
    const doc = document.querySelector('foliate-view').renderer.getContents()[0].doc
    doc.getSelection().selectAllChildren(doc.querySelectorAll('p')[1])
  })
  await first.button('写想法').click()
  await page.locator('textarea').fill('Across two devices')
  await first.button('保存标注').click()
  await first.button('目录').click()
  await first.button('第二章 灯塔').click()
  await expect(page.locator('.read-title')).toContainText('第二章')
  await first.exit()
  const other = await browser.newPage({ viewport: { width: 820, height: 1100 } })
  const second = await login(other)
  await second.open(title)
  await expect(other.locator('.read-title')).toContainText('第二章')
  await second.button('笔记').click()
  await expect(other.locator('.note')).toContainText('Across two devices')
  await second.button('关闭面板').click()
  await second.button('下一页').click()
  await expect(other.locator('.read-title')).toContainText('第三章')
  await second.exit()
  await expect
    .poll(
      async () =>
        (await (await other.request.get('/api/library')).json()).books.find((b) => b.title === title).progress
          .chapter,
    )
    .toContain('第三章')
  await first.open(title)
  await first.button('上一页').click()
  await expect(page.locator('.read-title')).toContainText('第一章')
  await first.exit()
  await expect(page.getByRole('dialog')).toContainText('选择阅读进度')
  await page.getByRole('button', { name: /云端/ }).click()
  await expect(page.locator('.hero-copy p')).toContainText('100%')
  await first.open(title)
  await expect(page.locator('.read-title')).toContainText('第三章')
  expect([...first.errors, ...second.errors]).toEqual([])
  await other.close()
})

async function resume(
  page: import('@playwright/test').Page,
  context: import('@playwright/test').BrowserContext,
  { button, open, exit, errors }: Awaited<ReturnType<typeof login>>,
) {
  await button(`详情：Read-${id}`).click()
  await button('保存到设备').click()
  await expect(button('移除离线副本')).toBeVisible()
  await button('关闭').click()
  await open(`Read-${id}`)
  await button('目录').click()
  await button('第二章 远方').click()
  await expect(page.locator('.read-title')).toContainText('第二章')
  await button('添加书签').click()
  await expect(button('移除书签')).toBeVisible()
  await exit()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await open(`Read-${id}`)
  await expect(page.locator('.read-title')).toContainText('第二章')
  await button('笔记').click()
  await expect(page.locator('.note')).toHaveCount(1)
  await button('关闭面板').click()
  await button('设置').click()
  await page.getByText('夜间', { exact: true }).click()
  await expect(page.locator('.reader')).toHaveAttribute('data-theme', 'night')
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = document.querySelector('foliate-view').renderer.getContents()[0].doc
        return doc.defaultView.getComputedStyle(doc.documentElement).backgroundColor
      }),
    )
    .toBe('rgb(24, 29, 33)')
  await button('关闭面板').click()
  await exit()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.banner')).toContainText('当前离线')
  await open(`Read-${id}`)
  await button('上一页').click()
  await expect(page.locator('.read-title')).toContainText('第一章')
  await button('添加书签').click()
  await expect(button('移除书签')).toBeVisible()
  await exit()
  await context.setOffline(false)
  await expect(page.locator('.banner')).toHaveCount(0)
  await expect
    .poll(async () => {
      const data = await (await page.request.get('/api/library')).json()
      return data.books.find((b) => b.title === `Read-${id}`).progress.chapter
    })
    .toContain('第一章')
  await open(`Read-${id}`)
  await button('笔记').click()
  await expect(page.locator('.note')).toHaveCount(2)
  expect(errors).toEqual([])
}
