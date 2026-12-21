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

const reader = () => ({ name: `reader-${id}-${test.info().testId}`, password: `reader-${id}-test` })

test.beforeEach(async ({ request }) => {
  const session = await request.post('/api/session', {
    data: { name: 'admin', password: process.env.ADMIN_PASSWORD },
  })
  expect(session.ok()).toBe(true)
  const created = await request.post('/api/users', { data: reader() })
  expect(created.ok()).toBe(true)
  await request.delete('/api/session')
})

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
  await page.getByPlaceholder('输入用户名').fill(reader().name)
  await page.getByPlaceholder('输入密码').fill(reader().password)
  await button('进入书库').click()
  return { button, open, exit, errors }
}

test('book import shows upload progress and waits for the server after a failed file', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const { errors } = await login(page)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: 256 * 1024,
  })
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*/api/books?name=progress*', requestStage: 'Response' }],
  })
  const name = `progress-${id}-long-book-title-for-mobile.txt`
  await page
    .locator('input[type=file]')
    .setInputFiles([file('empty.txt', ''), file(name, paragraph.repeat(1200))])
  const bar = page.getByRole('progressbar', { name: '图书导入进度' })
  await expect(page.getByRole('status')).toContainText(`2 / 2 · ${name}`)
  await expect(bar).toHaveAttribute('value', /^0\.\d+/)
  await expect(page.getByText('服务端处理中')).toBeVisible()
  await expect(bar).toBeVisible()
  await expect(bar).not.toHaveAttribute('value')
  await expect(page.locator('.topbar .import')).toBeDisabled()
  await cdp.send('Fetch.disable')
  await expect(bar).toHaveCount(0)
  await expect(page.getByRole('dialog')).toContainText('empty.txt：文件为空')
  await expect(page.locator('.book-main')).toContainText(`progress-${id}`)
  await expect(page.locator('.topbar .import')).toBeEnabled()
  expect(errors).toEqual([])
})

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

test('fixed pages keep keyboard focus, exact page jumps and zoomed reading position', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  const { button, open, errors } = await login(page)
  const pdf = await PDFDocument.create()
  for (let n = 1; n <= 3; n++) pdf.addPage().drawText(`Page ${n}`)
  const name = `Jump-${id}`
  await page.locator('input[type=file]').setInputFiles(file(`${name}.pdf`, await pdf.save()))
  await open(name)
  const slider = page.getByRole('slider', { name: '阅读进度' })
  await button('下一页').click()
  await expect(slider).toHaveValue('2')
  await button('上一页').press('Tab')
  await expect(slider).toBeFocused()
  await expect(slider).toHaveValue('2')
  await slider.press('ArrowLeft')
  await expect(slider).toHaveValue('1')
  await button('添加书签').press('Space')
  await expect(button('移除书签')).toBeVisible()
  const rect = (await slider.boundingBox())!
  await page.mouse.move(rect.x + 7, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width - 2, rect.y + rect.height / 2, { steps: 5 })
  await expect(page.locator('.scrub small')).toContainText('3 / 3')
  await expect(page.locator('.running-foot')).toContainText('1 / 3')
  await page.mouse.up()
  await expect(page.locator('.running-foot')).toContainText('3 / 3')
  await button('返回跳转前的位置').click()
  await expect(slider).toHaveValue('1')
  await button('设置').click()
  await page.getByLabel('缩放').press('End')
  await button('关闭面板').click()
  const viewport = page.locator('.fixed-viewport')
  await viewport.evaluate((el) => el.scrollTo(200, 580))
  await page.mouse.click(180, 350)
  await expect(page.locator('.reader')).toHaveClass(/immersive/)
  await expect(viewport.locator('canvas')).toBeVisible()
  await expect.poll(() => viewport.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([200, 580])
  expect(errors).toEqual([])
})

test('long books restore the current chapter and last scrolled line without drifting', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const { button, open, exit, errors } = await login(page)
  const name = `Scroll-${id}`
  const chapters = Array.from({ length: 40 }, (_, n) => `第${n + 1}章 标题\n${id}`)
  const lines = Array.from({ length: 80 }, (_, n) => `Paragraph ${n} with a few words. ${'一个词，一段话。'.repeat(6)}`)
  await page.locator('input[type=file]').setInputFiles(file(`${name}.txt`, [...chapters, ...lines].join('\n')))
  await open(name)
  const doc = page.frames()[1]
  await doc.locator('p').first().evaluate((el) => window.getSelection()!.selectAllChildren(el))
  await button('取消选择').click()
  expect(await doc.evaluate(() => window.getSelection()!.toString())).toBe('')
  await button('目录').click()
  await button('第40章 标题').click()
  await expect(page.locator('.read-title')).toContainText('第40章')
  await button('目录').click()
  await expect(page.locator('.entry[aria-current="location"]')).toBeInViewport()
  await expect(button('关闭面板')).toBeInViewport()
  await button('关闭面板').click()
  await button('返回跳转前的位置').click()
  await expect(page.locator('.read-title')).toContainText('第1章')
  await button('设置').click()
  await button('滚动').click()
  await button('关闭面板').click()
  await page.getByLabel('阅读进度').press('End')
  await expect(page.locator('.running-foot')).toContainText('40 / 40 节 · 100%')
  await page.evaluate(() => {
    document.querySelector('foliate-view').renderer.containerPosition = 2800
    document.querySelector<HTMLButtonElement>('[aria-label="返回书库"]')!.click()
  })
  await expect(page.locator('.books')).toBeVisible()
  await open(name)
  const offset = () => page.evaluate(() => document.querySelector('foliate-view').renderer.start)
  await expect.poll(offset).toBeGreaterThan(2700)
  await expect.poll(offset).toBeLessThan(2900)
  const resumed = await offset()
  await exit()
  await open(name)
  await expect.poll(offset).toBe(resumed)
  expect(errors).toEqual([])
})

test('PDF reflow wraps text, resumes long pages and falls back to the original for scans', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const { button, open, exit, errors } = await login(page)
  const name = `Reflow-${id}`
  const pdf = await PDFDocument.create()
  const first = pdf.addPage()
  first.drawText('The long river', { x: 50, y: 770, size: 22 })
  first.drawText('This is the first line of a para-\ngraph that wraps across the page.', {
    x: 50,
    y: 725,
    size: 12,
    lineHeight: 16,
  })
  for (let i = 0; i < 25; i++) {
    first.drawText(`Line ${i}. Along the winding river we found the old library.`, { x: 50, y: 675 - i * 20, size: 12 })
  }
  first.drawText('Distant lighthouse', { x: 50, y: 75, size: 12 })
  const scan = await pdf.embedPng(readFileSync('public/icon-192.png'))
  pdf.addPage().drawImage(scan, { x: 90, y: 180, width: 300, height: 300 })
  pdf.addPage().drawText('Across the sea', { x: 50, y: 700 })
  await page.locator('input[type=file]').setInputFiles(file(`${name}.pdf`, await pdf.save()))
  await open(name)
  await button('切换到文字重排').click()
  const viewport = page.locator('.fixed-viewport')
  const prose = page.locator('.pdf-prose')
  const offset = () => viewport.evaluate((el) => el.scrollTop)
  await expect(prose).toContainText('paragraph that wraps')
  await expect(viewport.locator('canvas')).toHaveCount(0)
  await expect(prose).toHaveCSS('font-size', '20px')
  await page.evaluate(() => {
    speechSynthesis.speak = () => {}
    speechSynthesis.cancel = () => {}
  })
  await button('朗读').click()
  await expect(page.locator('.fixed-speech').first()).toBeInViewport()
  await button('停止朗读').click()
  await expect(page.locator('.fixed-speech')).toHaveCount(0)
  await button('设置').click()
  await page.getByRole('slider', { name: '字号' }).press('ArrowRight')
  await page.getByRole('slider', { name: '行距' }).press('ArrowRight')
  await button('关闭面板').click()
  await expect(prose).toHaveCSS('font-size', '21px')
  await expect(prose).toHaveCSS('line-height', '39.9px')
  expect(await viewport.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await prose.locator('p').first().evaluate((el) => window.getSelection()!.selectAllChildren(el))
  await button('高亮 #f4bd30').click()
  await expect(page.locator('.fixed-mark').first()).toBeInViewport()
  await button('切换到 PDF 原版').click()
  await expect(viewport.locator('canvas')).toBeVisible()
  await expect(page.locator('.fixed-mark').first()).toBeInViewport()
  await button('切换到文字重排').click()
  await expect(prose).toBeVisible()
  await button('下一页').click()
  await expect.poll(offset).toBeGreaterThan(350)
  await expect(page.locator('.running-foot')).toContainText('1 / 3')
  const saved = await offset()
  await button('切换到 PDF 原版').click()
  await expect(viewport.locator('canvas')).toBeVisible()
  await button('切换到文字重排').click()
  await expect.poll(offset).toBe(saved)
  await exit()
  await open(name)
  await expect(prose).toHaveCSS('font-size', '21px')
  await expect.poll(offset).toBe(saved)
  await button('搜索').click()
  await page.getByPlaceholder('搜索全书…').fill('lighthouse')
  await page.locator('.entry').filter({ hasText: 'lighthouse' }).click()
  await expect(page.locator('.fixed-match').first()).toBeInViewport()
  await button('返回跳转前的位置').click()
  await expect.poll(offset).toBe(saved)
  await page.getByLabel('阅读进度').press('End')
  await expect(prose).toContainText('Across the sea')
  await button('上一页').click()
  await expect(page.locator('.running-foot')).toContainText('2 / 3')
  await expect(viewport.locator('canvas')).toBeVisible()
  await expect(prose).toHaveCount(0)
  await button('工具').click()
  await expect(button('本机识别当前页 · OCR')).toBeVisible()
  await button('关闭面板').click()
  await button('下一页').click()
  await expect(prose).toContainText('Across the sea')
  await button('设置').click()
  await button('滚动').click()
  await button('关闭面板').click()
  await expect(prose.filter({ hasText: 'Across the sea' })).toBeInViewport()
  await button('笔记').click()
  await page.locator('.note-text').click()
  await expect(page.locator('.fixed-mark').first()).toBeInViewport()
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

test('HTML rendition, typography, local study tools and note portability', async ({ page }) => {
  const { button, open, exit, errors } = await login(page)
  const name = `Study-${id}`
  const html = `<html><head><title>${name}</title></head><body><h1>First</h1><p>river</p><p>${paragraph}</p><script>throw Error('unexpected')</script><h1>Second</h1><p>${id}</p></body></html>`
  await page.locator('input[type=file]').setInputFiles(file(`${name}.html`, html))
  await open(name)
  const book = page.url().split('#read/')[1]
  expect(await (await page.request.get(`/api/books/${book}/file`)).text()).toBe(html)
  await button('设置').click()
  await page.getByLabel('中文竖排').check()
  await expect(page.locator('.read-bottom')).toBeVisible()
  const writing = () =>
    page.evaluate(() => {
      const doc = document.querySelector('foliate-view')?.renderer?.getContents()[0]?.doc
      return doc?.body && doc.defaultView.getComputedStyle(doc.body).writingMode
    })
  await expect.poll(writing).toBe('vertical-rl')
  await page.getByLabel('中文竖排').uncheck()
  await expect.poll(writing).toBe('horizontal-tb')
  await page.locator('.settings textarea').fill('p { text-indent: 2em; }')
  await expect
    .poll(() =>
      page
        .frames()[1]
        .locator('p')
        .first()
        .evaluate((el) => getComputedStyle(el).textIndent),
    )
    .toBe('40px')
  await button('恢复默认').click()
  await button('关闭面板').click()
  await button('工具').click()
  await button('本机词典').click()
  await page.locator('.reader-panel input[type=file]').setInputFiles(file('words.tsv', 'river\t河流'))
  await expect(page.locator('.reader-panel')).toContainText('已导入 1 行')
  await button('关闭面板').click()
  const select = () =>
    page
      .frames()[1]
      .locator('p')
      .first()
      .evaluate((el) => {
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.selectAllChildren(el)
      })
  await select()
  await button('查词').click()
  await expect(page.locator('.result')).toHaveText('河流')
  await button('关闭面板').click()
  await select()
  await button('波浪线').click()
  await button('写想法').click()
  await page.getByLabel('笔记标签').fill(`test-${id}，河流`)
  await page.locator('dialog textarea').fill('=1+1, "quote"\nnext line')
  await button('保存标注').click()
  await button('笔记').click()
  await expect(page.locator('.note')).toContainText('#河流')
  for (const format of ['csv', 'json']) {
    await page.getByLabel('笔记导出格式').selectOption(format)
    const pending = page.waitForEvent('download')
    await button('导出笔记').click()
    const path = await (await pending).path()
    const content = readFileSync(path, 'utf8')
    if (format === 'csv') expect(content).toContain("'=1+1")
    else expect(JSON.parse(content)[0].style).toBe('wave')
    page.once('dialog', (d) => d.accept())
    await button('删除标注').click()
    await expect(page.locator('.note')).toHaveCount(0)
    const upload = page.locator('.reader-panel input[type=file]')
    await upload.setInputFiles(file(`notes.${format}`, content))
    await expect(page.locator('.reader-panel')).toContainText('已导入 1 条')
    await upload.setInputFiles(file(`notes.${format}`, content))
    await expect(page.locator('.reader-panel')).toContainText('已导入 0 条')
  }
  await button('关闭面板').click()
  await exit()
  await button('全部笔记').click()
  await page.getByLabel('搜索全部笔记').fill(`test-${id}`)
  await expect(page.locator('.all-notes article')).toHaveCount(1)
  await page.locator('.all-notes article b').click()
  await expect(page.locator('.read-bottom')).toBeVisible()
  expect(errors).toEqual([])
})

test('bulk copies and offline HTML reading', async ({ page, context }) => {
  const { button, open, exit, errors } = await login(page)
  const name = `Cached-${id}`
  await page
    .locator('input[type=file]')
    .setInputFiles([
      file(`${name}.htm`, `<h1>${name}</h1><p>Readable offline.</p>`),
      file(`${name}-2.txt`, `extra ${id}`),
    ])
  await expect(page.locator('.book-main').filter({ hasText: name })).toHaveCount(2)
  await page.getByPlaceholder('搜索书名、作者、标签…').fill(name)
  await button('筛选').click()
  await page.getByText('批量加入书架 / 离线管理').click()
  await button('全选当前').click()
  await button('批量离线').click()
  await expect(button('批量离线')).toHaveCount(0)
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.book-main')).toHaveCount(2)
  await open(`${name}HTM`)
  await expect(page.frames()[1].locator('body')).toContainText('Readable offline.')
  await exit()
  await context.setOffline(false)
  await expect(page.locator('.banner')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('PDF spread, ink and local OCR work without the network', async ({ page, context }) => {
  const { open, button, errors } = await login(page)
  const name = `Scan-${id}`
  const pdf = await PDFDocument.create()
  for (const text of ['LOCAL READING', 'SECOND PAGE', 'THIRD PAGE'])
    pdf.addPage([600, 700]).drawText(text, { x: 60, y: 520, size: 44 })
  pdf.setSubject(id)
  await page.locator('input[type=file]').setInputFiles(file(`${name}.pdf`, await pdf.save()))
  await button(`详情：${name}`).click()
  await button('保存到设备').click()
  await expect(button('移除离线副本')).toBeVisible()
  await button('关闭').click()
  await open(name)
  await expect(page.locator('.fixed-page canvas')).toBeVisible()
  await button('工具').click()
  await button('手绘批注').click()
  const ink = page.locator('[data-ink="page:1"]')
  const rect = (await ink.boundingBox())!
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2
  await page.mouse.move(x - 60, y)
  await page.mouse.down()
  await page.mouse.move(x + 50, y + 10, { steps: 15 })
  await page.mouse.up()
  await expect(ink.locator('polyline[points]')).toHaveCount(1)
  await button('完成手绘').click()
  await button('设置').click()
  await page.getByLabel('双页显示').check()
  await page.getByText('顺时针旋转').click()
  await expect(page.locator('.fixed-page')).toHaveCount(2)
  await expect(ink.locator('polyline[points]')).toHaveCount(1)
  await button('恢复默认').click()
  await button('关闭面板').click()
  await button('目录').click()
  await page.getByLabel('页码').fill('3')
  await button('跳页').click()
  await expect(page.locator('.running-foot')).toContainText('3 / 3')
  await button('笔记').click()
  await page.locator('.note-text').click()
  await expect(page.locator('.running-foot')).toContainText('1 / 3')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await context.setOffline(true)
  await page.reload()
  await expect(ink.locator('polyline[points]')).toHaveCount(1)
  await button('切换到文字重排').click()
  await expect(page.locator('.pdf-prose')).toContainText('LOCAL READING')
  await expect(ink).toHaveCount(0)
  await button('切换到 PDF 原版').click()
  await expect(ink.locator('polyline[points]')).toHaveCount(1)
  await expect(page.locator('.fixed-text span').first()).toContainText('LOCAL READING')
  await button('工具').click()
  await button('本机识别当前页 · OCR').click()
  await expect(page.getByLabel('识别结果')).toHaveValue(/LOCAL\s*READING/i, { timeout: 25000 })
  await context.setOffline(false)
  expect(errors).toEqual([])
})

test.describe('mobile page turns', () => {
  test.use({ viewport: { width: 375, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })

  test('volume keys are opt-in and turn one logical page in the chapter frame and the reader', async ({ page }) => {
    const { open, button, exit, errors } = await login(page)
    const name = `Volume-${id}`
    await page.locator('input[type=file]').setInputFiles([file('volume.epub', epub), file(`${name}.cbz`, comic)])
    await open(title)
    const foot = page.locator('.running-foot')
    const chapter = page.frames()[1].locator('body')
    const send = (keys: KeyboardEventInit | KeyboardEventInit[], target = page.locator('body')) =>
      target.evaluate((el, keys) => {
        for (const init of Array.isArray(keys) ? keys : [keys]) {
          const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
          el.dispatchEvent(event)
          if (!event.defaultPrevented) return false
        }
        return true
      }, keys)
    const down = { key: 'AudioVolumeDown' }
    expect(await send(down, chapter)).toBe(false)
    await button('设置').tap()
    const toggle = page.getByLabel('音量键翻页')
    await expect(toggle).not.toBeChecked()
    await page.getByLabel('从右向左翻页').check()
    const saved = page.waitForResponse(
      (res) => res.url().endsWith('/api/preferences') && res.request().postDataJSON().volumeKeys && res.ok(),
    )
    await toggle.check()
    expect(await send(down)).toBe(false)
    await button('关闭面板').tap()
    await saved
    await expect(foot).toHaveText(/^1 \//)
    expect(await send({ ...down, isComposing: true }, chapter)).toBe(false)
    expect(await send({ key: 'AudioVolumeMute' }, chapter)).toBe(false)
    expect(await send({ key: 'Unidentified', code: 'AudioVolumeDown' }, chapter)).toBe(true)
    await expect(foot).toHaveText(/^2 \//)
    await button('搜索').tap()
    expect(await send(down, page.getByPlaceholder('搜索全书…'))).toBe(false)
    await button('关闭面板').tap()
    expect(await send({ key: 'AudioVolumeUp' }, chapter)).toBe(true)
    await expect(foot).toHaveText(/^1 \//)
    const repeat = { key: 'PageUp', repeat: true }
    expect(await send([down, repeat, down], chapter)).toBe(true)
    await expect(foot).toHaveText(/^3 \//)
    await exit()
    expect(await send(down)).toBe(false)
    await page.reload()
    await open(name)
    expect(await send({ ...down, repeat: true })).toBe(true)
    await expect(foot).toHaveText(/^1 \//)
    expect(await send(down)).toBe(true)
    await expect(foot).toHaveText(/^2 \//)
    expect(await send({ key: 'VolumeUp' })).toBe(true)
    await expect(foot).toHaveText(/^1 \//)
    await button('设置').tap()
    await toggle.uncheck()
    await button('关闭面板').tap()
    expect(await send(down)).toBe(false)
    expect(errors).toEqual([])
  })

  for (const format of ['epub', 'pdf']) {
    test(`${format} accepts a short slow swipe in either direction`, async ({ page, context }) => {
      const { open, button, errors } = await login(page)
      const name = format === 'epub' ? title : `Swipe-${id}`
      let bytes: Uint8Array = epub
      if (format === 'pdf') {
        const pdf = await PDFDocument.create()
        for (let n = 1; n <= 3; n++) pdf.addPage().drawText(`Page ${n}`)
        bytes = await pdf.save()
      }
      await page.locator('input[type=file]').setInputFiles(file(`${name}.${format}`, bytes))
      await open(name)
      const client = await context.newCDPSession(page)
      async function swipe(dx: number, dy: number, finish: 'touchEnd' | 'touchCancel' = 'touchEnd') {
        const start = Date.now() / 1000 - 0.32
        for (const [i, part] of [0, 0.5, 0.9, 1].entries()) {
          await client.send('Input.dispatchTouchEvent', {
            type: i ? 'touchMove' : 'touchStart',
            touchPoints: [{ x: 190 + dx * part, y: 360 + dy * part }],
            timestamp: start + i * 0.08,
          })
        }
        await client.send('Input.dispatchTouchEvent', { type: finish, touchPoints: [] })
      }
      const foot = page.locator('.running-foot')
      await swipe(-24, 9)
      await expect(foot).toHaveText(/^2 \//)
      await swipe(-12, 0)
      await expect(page.locator('.reader')).not.toHaveClass(/immersive/)
      await swipe(-18, 0)
      await swipe(-32, 60)
      await swipe(-96, 0, 'touchCancel')
      await expect(foot).toHaveText(/^2 \//)
      await swipe(24, -9)
      await expect(foot).toHaveText(/^1 \//)
      await button('设置').tap()
      await page.getByLabel('从右向左翻页').check()
      await button('关闭面板').tap()
      await swipe(24, 0)
      await expect(foot).toHaveText(/^2 \//)
      await swipe(-24, 0)
      await expect(foot).toHaveText(/^1 \//)
      if (format === 'pdf') {
        await button('设置').tap()
        await page.getByLabel('缩放').press('End')
        await button('关闭面板').tap()
        const offset = () => page.locator('.fixed-viewport').evaluate((el) => el.scrollLeft)
        const before = await offset()
        await swipe(96, 0)
        await expect.poll(offset).toBeLessThan(before)
        await expect(foot).toHaveText(/^1 \//)
      }
      expect(errors).toEqual([])
    })
  }
})

test('mobile flow direction, ruler, speech highlighting and auto scroll', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 780 })
  const { open, button, errors } = await login(page)
  const name = `Aids-${id}`
  await page.locator('input[type=file]').setInputFiles(file(`${name}.txt`, `${paragraph.repeat(15)} ${id}`))
  await open(name)
  await expect
    .poll(() => page.locator('.read-actions').evaluate((el) => el.scrollWidth <= el.clientWidth))
    .toBe(true)
  await button('设置').click()
  await button('恢复默认').click()
  await page.getByLabel('从右向左翻页').check()
  await button('关闭面板').click()
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('.running-foot')).toContainText('2 /')
  await page.evaluate(() => {
    speechSynthesis.speak = () => {}
    speechSynthesis.cancel = () => {}
  })
  await button('朗读').click()
  const speaking = () => page.frames()[1].evaluate(() => CSS.highlights.has('speech'))
  await expect.poll(speaking).toBe(true)
  await button('停止朗读').click()
  await expect.poll(speaking).toBe(false)
  await button('定时翻页').click()
  await page.getByText('开启阅读标尺').click()
  await expect(page.locator('.read-ruler')).toBeVisible()
  await button('定时翻页').click()
  await button('40').click()
  const offset = () => page.evaluate(() => document.querySelector('foliate-view').renderer.start)
  const before = await offset()
  await expect.poll(offset).toBeGreaterThan(before + 20)
  await button('定时翻页').click()
  await button('停止自动阅读').click()
  await button('设置').click()
  await button('恢复默认').click()
  await button('关闭面板').click()
  expect(errors).toEqual([])
})

test('DjVu file decodes locally and searches its text layer', async ({ page }) => {
  const { open, button, errors } = await login(page)
  const bytes = Buffer.from(
    '41542654464f524d00000029444a5655494e464f0000000a012c00c818002c011601545854610000000b000008',
    'hex',
  )
  const name = `Djvu-${id}`
  await page
    .locator('input[type=file]')
    .setInputFiles(file(`${name}.djvu`, Buffer.concat([bytes, Buffer.from(id)])))
  await open(name)
  await expect(page.locator('.fixed-page canvas')).toHaveAttribute('width', '200')
  await button('搜索').click()
  await page.getByPlaceholder('搜索全书…').fill(id)
  await expect(page.locator('.entry')).toContainText(id)
  expect(errors).toEqual([])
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
