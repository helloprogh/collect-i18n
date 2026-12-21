import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { BrowserCollector } from './collector.js'

// Use tsup's existing esbuild dependency, without adding a production runner dependency.
const require = createRequire(import.meta.url)
const { build } = require(require.resolve('esbuild', { paths: [require.resolve('tsup')] })) as {
  build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>
}

describe('real browser Key-only collection', () => {
  let collector: BrowserCollector
  let root = ''
  let artifactDir = ''
  let server: ReturnType<typeof createServer>

  beforeAll(async () => {
    const runtimePath = fileURLToPath(new URL('../../runtime/src/index.ts', import.meta.url))
    const markerPath = fileURLToPath(new URL('../../marker/src/index.ts', import.meta.url))
    const bundle = await build({
      stdin: { contents: `import { createKeyScanner } from ${JSON.stringify(runtimePath)};
        import { appendKeyMarker } from ${JSON.stringify(markerPath)};
        document.querySelectorAll('[data-fixture-key]').forEach(element => {
          element.textContent = appendKeyMarker(element.textContent, element.dataset.fixtureKey);
          element.removeAttribute('data-fixture-key');
        });
        document.querySelectorAll('[data-fixture-aria-key]').forEach(element => {
          element.setAttribute('aria-label', appendKeyMarker(element.getAttribute('aria-label'), element.dataset.fixtureAriaKey));
          element.removeAttribute('data-fixture-aria-key');
        });
        document.querySelectorAll('[data-fixture-title-key]').forEach(element => {
          const key = element.dataset.fixtureTitleKey;
          element.title = appendKeyMarker(element.title, key);
          element.addEventListener('update-title', () => { element.title = appendKeyMarker('另存为', key); });
          element.removeAttribute('data-fixture-title-key');
        });
        createKeyScanner();`, resolveDir: path.dirname(runtimePath) },
      bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
      alias: { '@collect-i18n/marker': markerPath },
    })
    const runtimeScript = bundle.outputFiles[0]!.text
    root = await mkdtemp(path.join(tmpdir(), 'collect-i18n-browser-e2e-'))
    artifactDir = path.join(root, 'evidence')
    await mkdir(artifactDir, { recursive: true })
    server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      if (request.url?.startsWith('/setup-error')) {
        response.end(`<script>throw new Error('Expected export "i18n" with a global Composer from src/lang.js')</script>`)
        return
      }
      const batch = (request.url ?? '').startsWith('/batch')
      const body = batch
        ? Array.from({ length: 100 }, (_v, index) =>
          `<span data-fixture-key="batch.key${index}">批量文本${index}</span>`,
        ).join('\n')
        : `<button data-testid="open-dialog" data-fixture-key="smoke.open">打开</button>
          <section id="dialog" hidden>
            <h1 id="target" data-fixture-key="smoke.dialog.title">采集烟测</h1>
          </section>
          <dialog id="confirm">
            <p>继续保存？</p>
            <button data-fixture-aria-key="smoke.dialog.confirm" aria-label="确定" style="width:16px;height:16px;padding:0"
              data-fixture-title-key="smoke.icon.tip" title="保存 &lt;b&gt;副本&lt;/b&gt; &amp; 分享">✓</button>
            <span role="tooltip" hidden data-fixture-key="smoke.icon.tip">保存副本并分享</span>
          </dialog>
          <p id="plain" data-i18n-key="plain.key">采集烟测</p>
          <p id="hidden" hidden data-fixture-key="hidden.key">采集烟测</p>
          <p style="position:absolute;top:2000px" data-fixture-key="offscreen.key">采集烟测</p>`
      response.end(`<!doctype html><html><head><meta charset="utf-8"><style>
        body { font: 16px sans-serif; padding: ${batch ? 0 : 32}px; margin: 0; }
        ${batch ? 'span { display:block; height:6px; line-height:6px; font-size:4px; }' : ''}
        #dialog { margin-top:24px; padding:20px; border:1px solid #ccc; }
      </style></head><body>${body}<script>${runtimeScript}</script><script>
        if (location.hash === '#/data') {
          fetch('/api/flags?tab=orders').then(r => r.json()).then(data => {
            if (data.enabled) document.querySelector('#dialog').hidden = false;
          }).catch(() => {});
        }
        document.querySelector('[data-testid="open-dialog"]')?.addEventListener('click', () => {
          document.querySelector('#dialog').hidden = false;
        });
      </script></body></html>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing smoke-test port')
    collector = new BrowserCollector({
      baseUrl: `http://127.0.0.1:${address.port}`, artifactDir,
      userDataDir: path.join(root, 'profile'), channel: 'chrome',
      viewport: { width: 1000, height: 700 }, defaultTimeoutMs: 10_000, loadingClearWaitMs: 100,
    })
    await collector.start()
  })

  afterAll(async () => {
    await collector?.close().catch(() => undefined)
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('launches and restarts Chromium headlessly even with a legacy false option', async () => {
    const browser = new BrowserCollector({
      baseUrl: 'http://127.0.0.1', artifactDir,
      userDataDir: path.join(root, 'legacy'), headless: false,
    })
    const driver = process.env.COLLECT_I18N_PLAYWRIGHT_MODULE || 'playwright-core'
    const { chromium } = await import(driver) as typeof import('playwright-core')
    const launch = vi.spyOn(chromium, 'launchPersistentContext')
    try {
      await browser.start()
      await browser.restart()
      expect(launch.mock.calls.map(([, options]) => options?.headless)).toEqual([true, true])
    } finally {
      launch.mockRestore()
      await browser.close()
    }
  })

  it('initializes only the configured settings and discards language changes during manual capture', async () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing port')
    const guarded = new BrowserCollector({
      baseUrl: `http://127.0.0.1:${address.port}`, artifactDir,
      userDataDir: path.join(root, 'guarded'),
      sourceTexts: new Map([['smoke.open', '打开']]),
      localeStorage: [
        { area: 'localStorage', name: 'companyLanguage', value: 'zh_CN' },
        { area: 'sessionStorage', name: 'ui.locale', value: 'zh' },
      ],
    })
    await guarded.start()
    try {
      await guarded.open('/')
      const page = guarded.activePage
      expect(await page.evaluate(() => [localStorage.getItem('companyLanguage'),
        sessionStorage.getItem('ui.locale'), localStorage.getItem('lang')])).toEqual(['zh_CN', 'zh', null])
      const before = await readdir(artifactDir)
      const capture = page.screenshot.bind(page)
      const screenshot = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
        const bytes = await capture(options)
        await page.evaluate(() => {
          Object.assign(window, { __COLLECT_I18N_KEYS__: { locales: () => [{ active: 'en', chinese: false }] } })
        })
        return bytes
      })
      await expect(guarded.capture({ key: 'smoke.open' }, 'manual')).rejects.toMatchObject({ code: 'locale_mismatch' })
      await expect(guarded.capture({ key: 'smoke.open' }, 'agent')).rejects.toMatchObject({ code: 'locale_mismatch' })
      expect(screenshot).toHaveBeenCalledTimes(1)
      expect(await readdir(artifactDir)).toEqual(before)
      expect(await page.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
    } finally {
      await guarded.close()
    }
  })

  it('executes a plan with marker-bearing role names and persists Key-only evidence', async () => {
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route: '/',
      steps: [
        { type: 'goto', path: '/' },
        { type: 'click', locator: { kind: 'role', value: 'button', name: '打开' } },
        { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 5_000 },
      ],
      rationale: `browser smoke ${randomUUID()}`,
    }, 'agent')
    const bytes = await readFile(evidence.screenshotPath)
    expect(bytes.length).toBeGreaterThan(1_000)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(evidence.screenshotSha256)
    expect(path.basename(evidence.screenshotPath)).toContain(evidence.screenshotSha256)
    expect(evidence).toMatchObject({ key: 'smoke.dialog.title', binding: 'marker', source: 'agent', text: '采集烟测' })
    expect(await collector.activePage.getByRole('button', { name: '打开', exact: true }).count()).toBe(1)
    for (const legacy of ['occurrenceId', 'evidenceGrade', 'evidenceProof']) expect(evidence).not.toHaveProperty(legacy)
    expect(await collector.activePage.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
  })

  it('loads a different hash document and drops the scenario before ordinary route reuse', async () => {
    const route = '/#/data'
    await collector.open('/#/start')
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route,
      mocks: [{ id: 'tab', method: 'GET', url: '**/api/flags?tab=orders', body: { enabled: true }, once: true }],
      steps: [{ type: 'reload' }, { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 1_500 }],
    }, 'manual')
    expect(evidence.mockHits).toEqual([{ id: 'tab', count: 1 }])
    await expect(collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route,
      steps: [{ type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 200 }],
    })).rejects.toMatchObject({ code: 'key_not_found' })
    expect(await collector.activePage.locator('#dialog').isVisible()).toBe(false)
  })

  it('retains key_not_found when API data fails the rendering condition and clears rules on failure', async () => {
    const route = '/#/data'
    await expect(collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route,
      mocks: [{ id: 'disabled', url: '/api/flags', body: { enabled: false } }],
      steps: [{ type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 250 }],
    })).rejects.toMatchObject({
      code: 'key_not_found', details: { mockHits: [{ id: 'disabled', count: 1 }] },
    })
    const type = await collector.activePage.evaluate(async () => (await fetch('/api/flags')).headers.get('content-type'))
    expect(type).toContain('text/html')
  })

  it('reserves once rules before a delayed response and records manual hits separately', async () => {
    await collector.open('/')
    collector.setMockRules([
      { id: 'first', method: 'get', url: '/api/status', body: 'waiting', delayMs: 100, once: true },
      { id: 'next', method: 'GET', url: '/api/status', body: 'done' },
    ])
    try {
      const statuses = await collector.activePage.evaluate(async () => Promise.all(
        ['first', 'second'].map(async name => (await fetch('/api/status?request=' + name)).text()),
      ))
      expect(statuses.sort()).toEqual(['done', 'waiting'])
      const evidence = await collector.capture({ key: 'smoke.open' }, 'manual')
      expect(evidence.mockHits).toEqual([{ id: 'first', count: 1 }, { id: 'next', count: 1 }])
    } finally {
      collector.setMockRules([])
    }
  })

  it('reissues the initial request for an explicit reload on the same hash URL', async () => {
    const route = '/#/data'
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route,
      mocks: [{ id: 'load', method: 'GET', url: '/api/flags', body: { enabled: true } }],
      steps: [
        { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 1_500 },
        { type: 'reload' },
        { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 1_500 },
      ],
    })
    expect(evidence.mockHits).toEqual([{ id: 'load', count: 2 }])
  })

  it('never falls back to equal text, legacy data attributes, hidden or offscreen markers', async () => {
    await collector.open('/')
    expect(await collector.captureVisibleTargets(['plain.key', 'hidden.key', 'offscreen.key'])).toEqual([])
    await expect(collector.waitForKey('plain.key', 150)).rejects.toMatchObject({ code: 'key_not_found' })
    await expect(collector.capture({ key: 'plain.key' }, 'manual')).rejects.toMatchObject({ code: 'key_not_found' })
  })

  it('re-resolves stale caller rectangles and rejects a removed live key', async () => {
    await collector.open('/')
    await collector.activePage.getByTestId('open-dialog').click()
    const target = await collector.waitForKey('smoke.dialog.title', 1_000)
    const stale = { ...target, rect: { x: 0, y: 0, width: 1, height: 1 } }
    const evidence = await collector.capture(stale)
    expect(evidence.rect).toEqual(target.rect)
    await collector.activePage.locator('#target').evaluate(element => { element.textContent = '采集烟测' })
    await expect(collector.capture(target)).rejects.toMatchObject({ code: 'key_not_found' })
  })

  it('discards screenshots when the marker disappears during screenshot, with no temp artifact leak', async () => {
    await collector.open('/')
    await collector.activePage.getByTestId('open-dialog').click()
    const before = await readdir(artifactDir)
    const page = collector.activePage
    const screenshot = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
      const bytes = await screenshot(options)
      await page.locator('#target').evaluate(element => { element.setAttribute('hidden', '') })
      return bytes
    })
    try {
      await expect(collector.capture({ key: 'smoke.dialog.title' })).rejects.toMatchObject({ code: 'key_not_found' })
      expect(await readdir(artifactDir)).toEqual(before)
      expect(await page.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('restores manual and CLI batch capture APIs without legacy grade arguments', async () => {
    await collector.open('/')
    await collector.activePage.getByTestId('open-dialog').click()
    const manual = await collector.listenAndCapture('smoke.dialog.title', 1_000)
    expect(manual.source).toBe('manual')
    const batch = await collector.captureBatch(['smoke.dialog.title', 'plain.key', 'smoke.dialog.title'], 'agent')
    expect(batch).toHaveLength(1)
    expect(batch[0]!.evidence).toMatchObject({ key: 'smoke.dialog.title', source: 'agent', binding: 'marker' })
    expect((await collector.captureDeterministic('smoke.dialog.title')).source).toBe('deterministic')
  })

  it('reports the browser startup exception even if no collector runtime loaded', async () => {
    await expect(collector.open('/setup-error?token=private')).rejects.toMatchObject({
      code: 'collector_not_ready',
      message: expect.stringContaining('Expected export "i18n" with a global Composer from src/lang.js'),
    })
  })

  it('sweeps declared dialogs and real hover triggers before ordinary controls, skipping unsafe actions', async () => {
    await collector.open('/')
    const page = collector.activePage
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', `
        <form><button aria-haspopup="dialog">Submit form</button></form>
        <button aria-haspopup="dialog">删除</button>
        <button aria-haspopup="dialog">确定</button>
        <button aria-haspopup="dialog">Blocked</button>
        <div aria-describedby="tip" id="help">Help</div>
        <span id="tip" role="tooltip" hidden>Tooltip</span>
        <button id="show" aria-haspopup="dialog">Open the modal</button>
      `)
      document.getElementById('show')!.onclick = () => document.querySelector('dialog')!.showModal()
      document.getElementById('help')!.onmouseenter = event => {
        if (event.isTrusted) document.getElementById('tip')!.hidden = false
      }
    })
    expect(await collector.interactionSweepStep('Blocked')).toBe(true)
    expect(await page.locator('dialog').isVisible()).toBe(true)
    expect(await page.locator('#dialog').isVisible()).toBe(false)
    await collector.dismissOverlays()
    expect(await collector.interactionSweepStep('Blocked')).toBe(true)
    expect(await page.locator('#tip').isVisible()).toBe(true)
    expect(await page.locator('#dialog').isVisible()).toBe(false)
    await collector.dismissOverlays()
    expect(await collector.interactionSweepStep('Blocked')).toBe(true)
    expect(await page.locator('#dialog').isVisible()).toBe(true)
    expect(await collector.interactionSweepStep('Blocked')).toBe(false)
  })

  it('rejects loading-covered targets but preserves the viewport for unrelated loaders', async () => {
    await collector.open('/')
    await collector.activePage.getByTestId('open-dialog').click()
    const target = await collector.waitForKey('smoke.dialog.title', 1_000)
    const before = await readdir(artifactDir)
    await collector.activePage.evaluate(rect => {
      const overlay = document.createElement('div')
      overlay.id = 'loading'
      overlay.setAttribute('data-collect-i18n-loading', '')
      overlay.style.cssText = `position:fixed;z-index:100;background:white;left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px`
      document.body.append(overlay)
    }, target.rect)
    await expect(collector.capture(target)).rejects.toMatchObject({ code: 'loading_overlay_timeout' })
    expect(await readdir(artifactDir)).toEqual(before)
    await collector.activePage.locator('#loading').evaluate(element => {
      element.setAttribute('style', 'position:fixed;left:900px;top:600px;width:40px;height:40px;background:white')
    })
    const evidence = await collector.capture(target)
    const bytes = await readFile(evidence.screenshotPath)
    expect(bytes.readUInt32BE(16)).toBe(1000)
    expect(bytes.readUInt32BE(20)).toBe(700)
  })

  it('captures a 16x16 accessible icon with a red border above a native modal and full context', async () => {
    await collector.open('/')
    const page = collector.activePage
    await page.locator('dialog').evaluate(element => (element as HTMLDialogElement).showModal())
    expect(await page.getByRole('button', { name: '确定', exact: true }).count()).toBe(1)
    const evidence = await collector.listenAndCapture('smoke.dialog.confirm', 1_000)
    expect(evidence.rect).toMatchObject({ width: 16, height: 16 })
    const bytes = await readFile(evidence.screenshotPath)
    expect(bytes.readUInt32BE(16)).toBe(1000)
    expect(bytes.readUInt32BE(20)).toBe(700)
    const border = await page.evaluate(async ({ png, rect }) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + png
      await image.decode()
      const context = document.createElement('canvas').getContext('2d')!
      context.drawImage(image, Math.round(rect.x) - 2, Math.round(rect.y) + 8, 1, 1, 0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data]
    }, { png: bytes.toString('base64'), rect: evidence.rect })
    expect(border).toEqual([239, 68, 68, 255])
    expect(await page.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
  })

  it('shows native title text beside a corner icon above the modal, preferring a visible DOM tooltip', async () => {
    await collector.open('/')
    const page = collector.activePage
    const key = 'smoke.icon.tip'
    const title = '保存 <b>副本</b> & 分享'
    const button = page.locator('#confirm button')
    await page.locator('#confirm').evaluate(element => {
      const dialog = element as HTMLDialogElement
      dialog.style.cssText = 'position:fixed;inset:auto 0 0 auto;margin:0;padding:6px;text-align:right'
      dialog.showModal()
    })
    const inspect = () => page.evaluate(async () => {
      const note = document.querySelector<HTMLElement>('[data-collect-i18n-capture-marker] [data-collect-i18n-title]')
      if (!note) return null
      const button = document.querySelector<HTMLButtonElement>('#confirm button')!
      const icon = button.getBoundingClientRect()
      const box = note.getBoundingClientRect()
      // Detect clipping by the top-layer popover as well as the viewport.
      const ratio = await new Promise<number>(resolve => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect()
          resolve(entry!.intersectionRatio)
        })
        observer.observe(note)
      })
      return {
        title: button.title, text: note.textContent, ratio,
        visible: box.width > 0 && box.height > 0 && note.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        topLayer: Boolean(note.closest(':popover-open')),
        overlaps: box.left < icon.right && box.right > icon.left && box.top < icon.bottom && box.bottom > icon.top,
      }
    })
    const frames: Awaited<ReturnType<typeof inspect>>[] = []
    const capture = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementation(async options => {
      frames.push(await inspect())
      return capture(options)
    })
    try {
      const evidence = await collector.listenAndCapture(key, 1_000)
      expect(frames[0]).toMatchObject({ title, visible: true, topLayer: true, overlaps: false })
      expect(frames[0]?.text).toMatch(/title/i)
      expect(frames[0]?.text).toContain(title)
      expect(frames[0]?.ratio).toBeGreaterThan(0.99)
      expect(evidence).toMatchObject({ binding: 'marker', attribute: 'title', text: title, rect: { width: 16, height: 16 } })
      expect(await button.getAttribute('title')).toBe(title)
      expect(await page.locator('[data-collect-i18n-capture-marker], [data-collect-i18n-title]').count()).toBe(0)

      await button.evaluate(element => element.addEventListener('mouseenter', () => {
        document.querySelector<HTMLElement>('#confirm [role=tooltip]')!.hidden = false
      }))
      await button.hover()
      const tooltip = await collector.capture({ key }, 'agent')
      expect(tooltip.text).toBe('保存副本并分享')
      expect(frames[1]).toBeNull()
    } finally { spy.mockRestore() }
  })

  it('discards the annotation if the same Key receives a different title during capture', async () => {
    await collector.open('/')
    const page = collector.activePage
    await page.locator('#confirm').evaluate(dialog => (dialog as HTMLDialogElement).showModal())
    const before = await readdir(artifactDir)
    const screenshot = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
      const bytes = await screenshot(options)
      await page.locator('#confirm button').dispatchEvent('update-title')
      return bytes
    })
    try {
      await expect(collector.capture({ key: 'smoke.icon.tip' })).rejects.toMatchObject({ code: 'target_changed' })
      expect(await readdir(artifactDir)).toEqual(before)
      expect(await page.locator('[data-collect-i18n-title]').count()).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('cleans up the highlight and never asks Playwright to write a late screenshot on timeout', async () => {
    await collector.open('/')
    const page = collector.activePage
    const before = await readdir(artifactDir)
    const screenshot = vi.spyOn(page, 'screenshot').mockRejectedValueOnce(new Error('Timeout 20000ms exceeded'))
    try {
      await expect(collector.capture({ key: 'smoke.open' }, 'manual')).rejects.toMatchObject({ code: 'capture_timeout' })
      expect(screenshot).toHaveBeenCalledWith({ fullPage: false, type: 'png', timeout: 10_000 })
      expect(await readdir(artifactDir)).toEqual(before)
      expect(await page.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
    } finally { screenshot.mockRestore() }
  })

  it('batch-captures 100 actual runtime marker keys inside the 30s budget', async () => {
    await collector.open('/batch')
    const keys = Array.from({ length: 100 }, (_v, index) => `batch.key${index}`)
    const started = Date.now()
    const results = await collector.captureDeterministicBatch(keys)
    const elapsedMs = Date.now() - started
    expect(results).toHaveLength(100)
    expect(results.every((item) => item.evidence !== undefined)).toBe(true)
    expect(elapsedMs).toBeLessThan(30_000)
    console.info(`100 live-key screenshots: ${elapsedMs}ms`)
  })
})
