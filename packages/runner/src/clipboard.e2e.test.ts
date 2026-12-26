import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { BrowserCollector } from './collector.js'

// Exercise native copy/paste and the real scanner on a local, secure origin.
async function clipboardFixture() {
  const require = createRequire(import.meta.url)
  const { build } = require(require.resolve('esbuild', { paths: [require.resolve('tsup')] })) as {
    build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>
  }
  const bundle = await build({
    stdin: { resolveDir: fileURLToPath(new URL('../../', import.meta.url)), contents: `
      import { createKeyScanner } from './runtime/src/index.ts'
      import { appendKeyMarker } from './marker/src/index.ts'
      const hint = document.querySelector('#hint')
      hint.textContent = appendKeyMarker('已粘贴', 'clipboard.hint')
      createKeyScanner()
      if (location.pathname === '/seeded' || location.hash === '#/import') {
        navigator.clipboard.readText().then(text => { if (text === '初始数据') hint.hidden = false })
      }
      const log = document.querySelector('output')
      const board = document.querySelector('#board')
      document.oncopy = event => {
        if (!event.isTrusted) return
        log.value += 'copy '
        if (document.activeElement === board) {
          event.preventDefault()
          event.clipboardData.setData('text/plain', '画布节点')
        }
      }
      document.onpaste = event => {
        if (!event.isTrusted) return
        log.value += 'paste '
        if (document.activeElement === board) {
          event.preventDefault()
          if (event.clipboardData.getData('text/plain') === '画布节点') hint.hidden = false
        }
      }
      document.oninput = event => {
        if (event.isTrusted && event.inputType === 'insertFromPaste') hint.hidden = false
      }
      document.querySelector('#redirect').onfocus = () => document.querySelector('#previous').select()
      document.querySelector('#async').onclick = () => {
        setTimeout(() => navigator.clipboard.writeText('异步复制'), 150)
      }
      document.querySelector('#show').onclick = () => { hint.hidden = false }
      document.querySelector('#marked').value = appendKeyMarker('复制译文', 'board.copy')
    ` },
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    alias: { '@collect-i18n/marker': fileURLToPath(new URL('../../marker/src/index.ts', import.meta.url)) },
  })
  return `<!doctype html><meta charset="utf-8">
    <div id="editor" contenteditable="true"></div>
    <div id="wrapper"><input type="hidden"><textarea></textarea></div>
    <div id="board" tabindex="0"><input type="hidden"><canvas></canvas></div>
    <p id="source">复制<b>文本</b></p>
    <input id="previous" value="旧选区"><input id="disabled" disabled value="禁用">
    <input id="redirect" value="重定向">
    <input id="marked">
    <button id="async">复制</button><button id="show">显示</button>
    <p hidden id="hint"></p><output hidden></output>
    <script>${bundle.outputFiles[0]!.text}</script>`
}

describe('native clipboard steps in headless Chromium', () => {
  const origin = 'http://127.0.0.1'
  const url = origin + '/clipboard'
  const plan = { version: 1, targetKey: 'clipboard.hint' } as const
  const css = (value: string) => ({ kind: 'css', value } as const)
  const paste = { type: 'paste', locator: css('#wrapper') } as const
  const wait = { type: 'waitForClipboard', timeoutMs: 2_000 } as const
  const hint = { type: 'waitForKey', key: plan.targetKey, timeoutMs: 1_000 } as const
  let collector: BrowserCollector
  let root = ''

  beforeAll(async () => {
    const body = await clipboardFixture()
    root = await mkdtemp(join(tmpdir(), 'collect-clipboard-'))
    collector = new BrowserCollector({
      baseUrl: origin, artifactDir: root, userDataDir: join(root, 'profile'),
      viewport: { width: 800, height: 600 }, channel: 'chrome', loadingClearWaitMs: 100,
    })
    await collector.start()
    await collector.activePage.route(origin + '/{clipboard,seeded}', route => route.fulfill({ contentType: 'text/html', body }))
  })

  beforeEach(async () => {
    await collector.activePage.goto(url)
    expect(await collector.captureVisibleTargets([plan.targetKey])).toEqual([])
  })

  afterAll(async () => {
    await collector?.close()
    if (root) await rm(root, { recursive: true, force: true })
  })

  async function expectCleared() {
    const page = collector.activePage
    const state = await page.evaluate(async () =>
      (await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })).state)
    expect(state).not.toBe('granted')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    try {
      await page.bringToFront()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('')
    } finally { await page.context().clearPermissions() }
  }

  it('pastes rich HTML and plain fallback into an editor and a wrapped textarea, then revokes access', async () => {
    const page = collector.activePage
    const evidence = await collector.executePlan({
      ...plan, steps: [
        { type: 'paste', locator: css('#editor'), text: '纯文本', html: '<b>富文本</b>' },
        paste, hint,
      ],
    })
    expect(evidence).toMatchObject({ key: plan.targetKey, binding: 'marker', text: '已粘贴' })
    expect((await readFile(evidence.screenshotPath)).length).toBeGreaterThan(0)
    expect(await page.locator('#editor').textContent()).toBe('富文本')
    expect(await page.locator('textarea').inputValue()).toBe('纯文本')
    expect(await page.locator('output').textContent()).toBe('paste paste ')
    await expectCleared()
  })

  it.each([false, true])('runs custom copy/paste on a canvas with a hidden input (locator=%s)', async targeted => {
    const locator = css('#board')
    const evidence = await collector.executePlan({
      ...plan, steps: [
        ...(targeted ? [] : [{ type: 'focus', locator } as const]),
        { type: 'copy', ...(targeted ? { locator, selectAll: false } : {}), timeoutMs: 1_000 },
        { ...wait, text: '画布节点' },
        { type: 'paste', ...(targeted ? { locator } : {}), timeoutMs: 1_000 }, hint,
      ],
    })
    expect(evidence.key).toBe(plan.targetKey)
    expect(await collector.activePage.locator('output').textContent()).toBe('copy paste ')
  })

  it('waits for a button to write asynchronously before pasting', async () => {
    await collector.executePlan({
      ...plan, steps: [{ type: 'click', locator: css('#async') }, wait, paste, hint],
    })
    expect(await collector.activePage.locator('textarea').inputValue()).toBe('异步复制')
  })

  it('selects the visible field in a wrapper when copying', async () => {
    const page = collector.activePage
    await page.locator('textarea').fill('输入框内容')
    await page.locator('#previous').selectText()
    await collector.executePlan({
      ...plan, steps: [
        { type: 'copy', locator: css('#wrapper') }, { ...wait, text: '输入框内容' },
        { type: 'paste', locator: css('#editor') }, hint,
      ],
    })
    expect(await page.locator('#editor').textContent()).toBe('输入框内容')
  })

  it('compares translated text without the runtime marker and leaves native clipboard formats intact', async () => {
    await collector.executePlan({
      ...plan, steps: [{ type: 'copy', locator: css('#marked') }, { ...wait, text: '复制译文' }, paste, hint],
    })
    const page = collector.activePage
    expect(await page.locator('textarea').inputValue()).toBe(await page.locator('#marked').inputValue())
  })

  it('copies a static selection across nested elements even with an old input selection', async () => {
    const page = collector.activePage
    await page.locator('#previous').selectText()
    await collector.executePlan({
      ...plan, steps: [{ type: 'copy', locator: css('#source') }, { ...wait, text: '复制文本' }, paste, hint],
    })
    expect(await page.locator('textarea').inputValue()).toBe('复制文本')
  })

  it.each(['#disabled', '#redirect'])('never sends shortcuts to the previous field when targeting %s', async id => {
    const page = collector.activePage
    for (const type of ['copy', 'paste'] as const) {
      await page.locator('#previous').selectText()
      await expect(collector.executePlan({
        ...plan, steps: [
          { type: 'setClipboard', text: '替换' },
          { type, locator: css(id), timeoutMs: 500 }, hint,
        ],
      })).rejects.toMatchObject({ code: 'plan_step_failed', details: { failedStep: { index: 2, type } } })
      expect(await page.locator('output').textContent()).toBe('')
      expect(await page.locator('#previous').inputValue()).toBe('旧选区')
    }
  })

  it('clears data and revokes access on mismatch without leaking copied or expected text', async () => {
    const result = collector.executePlan({
      ...plan, steps: [
        { type: 'setClipboard', text: '内部数据' },
        { ...wait, text: '预期数据', timeoutMs: 200 },
      ],
    })
    await expect(result).rejects.toMatchObject({
      code: 'plan_step_failed', details: { failedStep: { index: 2, type: 'waitForClipboard' } },
    })
    const error = await result.catch(error => error)
    expect(String(error) + JSON.stringify(error)).not.toMatch(/内部数据|预期数据/)
    await expectCleared()
  })

  it('leaves clipboard data and permissions intact for plans without clipboard steps', async () => {
    const page = collector.activePage
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    try {
      await page.bringToFront()
      await page.evaluate(() => navigator.clipboard.writeText('保留'))
      await collector.executePlan({ ...plan, steps: [{ type: 'click', locator: css('#show') }, hint] })
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('保留')
    } finally {
      await page.evaluate(() => navigator.clipboard.writeText(''))
      await page.context().clearPermissions()
    }
  })

  it.each([
    ['about:blank', '/seeded'],
    [url + '#/board', '/clipboard#/import'],
  ])('seeds before the application reads on mount from %s', async (start, path) => {
    await collector.activePage.goto(start)
    const evidence = await collector.executePlan({
      ...plan, steps: [{ type: 'setClipboard', text: '初始数据' }, { type: 'goto', path }, hint],
    })
    expect(evidence.key).toBe(plan.targetKey)
    await expectCleared()
  })

  it('keeps target previews out of errors for ambiguous locators', async () => {
    await collector.activePage.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<p>隐藏数据A</p><p>隐藏数据B</p>')
    })
    const error = await collector.executePlan({
      ...plan, steps: [{ type: 'copy', locator: css('p') }],
    }).catch(reason => reason)
    expect(error).toMatchObject({ code: 'plan_step_failed', message: expect.stringContaining('多个') })
    expect(String(error) + JSON.stringify(error)).not.toContain('隐藏数据')
  })

  it('stops before paste on an external redirect and clears via a local document', async () => {
    const page = collector.activePage
    const other = 'http://localhost/elsewhere'
    await page.route(other, route => route.fulfill({ contentType: 'text/html', body: '<textarea autofocus></textarea>' }))
    await page.evaluate(href => {
      const link = document.createElement('a')
      link.href = href
      link.textContent = '跳转'
      document.body.append(link)
    }, other)
    await expect(collector.executePlan({
      ...plan, steps: [{ type: 'setClipboard', text: '本地数据' }, { type: 'click', locator: css('a') }, { type: 'paste' }],
    })).rejects.toMatchObject({ code: 'navigation_out_of_origin' })
    expect(await page.locator('textarea').inputValue()).toBe('')
    await page.goto(url)
    await expectCleared()
  })

  it('bounds a stalled native clipboard read by the step timeout', async () => {
    await collector.activePage.evaluate(() => {
      navigator.clipboard.readText = () => new Promise<string>(() => {})
    })
    await expect(collector.executePlan({
      ...plan, steps: [{ ...wait, timeoutMs: 250 }],
    })).rejects.toMatchObject({ code: 'plan_step_failed', details: { failedStep: { type: 'waitForClipboard' } } })
    await collector.activePage.goto(url)
    await expectCleared()
  }, 10_000)

  it('cleans up even when the overall deadline closes the original page', async () => {
    const browser = new BrowserCollector({
      baseUrl: origin, artifactDir: root, userDataDir: join(root, 'deadline'),
      channel: 'chrome', planTimeoutMs: 1_500,
    })
    try {
      await browser.start()
      const context = browser.activePage.context()
      await browser.activePage.route(url, route => route.fulfill({ contentType: 'text/html', body: '<p>测试</p>' }))
      await browser.activePage.goto(url)
      await expect(browser.executePlan({
        ...plan, steps: [{ type: 'setClipboard', text: '临时数据' }, { type: 'wait', milliseconds: 5_000 }],
      })).rejects.toMatchObject({ code: 'plan_deadline' })
      const page = browser.activePage
      await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<p>测试</p>' }))
      await page.goto(url)
      expect(context.pages()).toHaveLength(1)
      expect(page.context()).toBe(context)
      expect(await page.evaluate(async () => (await navigator.permissions.query({
        name: 'clipboard-read' as PermissionName,
      })).state)).not.toBe('granted')
      await context.grantPermissions(['clipboard-read'], { origin })
      await page.bringToFront()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('')
    } finally { await browser.close() }
  })
})
