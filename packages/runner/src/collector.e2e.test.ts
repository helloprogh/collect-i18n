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
      const batch = (request.url ?? '').startsWith('/batch')
      const body = batch
        ? Array.from({ length: 100 }, (_v, index) =>
          `<span data-fixture-key="batch.key${index}">批量文本${index}</span>`,
        ).join('\n')
        : `<button data-testid="open-dialog" data-fixture-key="smoke.open">打开</button>
          <section id="dialog" hidden>
            <h1 id="target" data-fixture-key="smoke.dialog.title">采集烟测</h1>
          </section>
          <p id="plain" data-i18n-key="plain.key">采集烟测</p>
          <p id="hidden" hidden data-fixture-key="hidden.key">采集烟测</p>
          <p style="position:absolute;top:2000px" data-fixture-key="offscreen.key">采集烟测</p>`
      response.end(`<!doctype html><html><head><meta charset="utf-8"><style>
        body { font: 16px sans-serif; padding: ${batch ? 0 : 32}px; margin: 0; }
        ${batch ? 'span { display:block; height:6px; line-height:6px; font-size:4px; }' : ''}
        #dialog { margin-top:24px; padding:20px; border:1px solid #ccc; }
      </style></head><body>${body}<script>${runtimeScript}</script><script>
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
      userDataDir: path.join(root, 'profile'), channel: 'chrome', headless: true,
      viewport: { width: 1000, height: 700 }, defaultTimeoutMs: 10_000, loadingClearWaitMs: 100,
    })
    await collector.start()
  })

  afterAll(async () => {
    await collector?.close().catch(() => undefined)
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    if (root) await rm(root, { recursive: true, force: true })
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
    for (const legacy of ['occurrenceId', 'evidenceGrade', 'evidenceProof']) expect(evidence).not.toHaveProperty(legacy)
    expect(await collector.activePage.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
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

  it('rejects loading-covered targets, but crops away unrelated loading regions', async () => {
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
    // PNG IHDR records the actual crop dimensions, not the full 1000x700 frame.
    expect(bytes.readUInt32BE(16)).toBeLessThan(1000)
    expect(bytes.readUInt32BE(20)).toBeLessThan(700)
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
