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
          const key = element.dataset.fixtureAriaKey;
          element.setAttribute('aria-label', appendKeyMarker(element.getAttribute('aria-label'), key));
          element.setAttribute('aria-description', appendKeyMarker('保存 <b>当前</b> 订单', key + '.description'));
          element.addEventListener('update-name', () => {
            element.setAttribute('aria-label', appendKeyMarker('提交', key));
          });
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
            ${request.url === '/replacement' ? '<h1 id="other" hidden data-fixture-key="smoke.dialog.title">采集烟测</h1>' : ''}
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
        if (location.pathname === '/moving') {
          const board = document.createElement('canvas')
          board.width = 480
          board.height = 140
          board.style.cssText = 'display:block;cursor:grab;background:#eef2ff;touch-action:none'
          document.body.prepend(board)
          document.querySelector('[data-testid="open-dialog"]').hidden = true
          const hint = document.querySelector('#dialog')
          const dropped = document.querySelector('#hidden')
          let start
          board.onpointerdown = event => {
            if (!event.isTrusted || event.button !== 0) return
            board.setPointerCapture(event.pointerId)
            start = event.clientX
            dropped.hidden = true
            board.dataset.pressed = 'yes'
          }
          board.onpointermove = event => {
            if (event.isTrusted && event.buttons === 1 && Math.abs(event.clientX - start) > 30) hint.hidden = false
          }
          board.onpointerup = () => {
            hint.hidden = true
            dropped.hidden = false
            board.dataset.pressed = 'no'
            start = undefined
          }
        }
        if (location.pathname === '/polling') {
          const timer = setInterval(async () => {
            try {
              const result = await fetch('/api/job').then(response => response.json())
              if (result.status === 'DONE') {
                clearInterval(timer)
                document.querySelector('#dialog').hidden = false
              }
            } catch { /* stale poll cancelled at transition */ }
          }, 75)
        }
        if (location.pathname === '/scoped') {
          const submit = document.querySelector('[data-testid="open-dialog"]')
          const row = document.createElement('div')
          row.dataset.testid = "row-42"
          submit.before(row)
          row.append(submit)
          row.insertAdjacentHTML('beforebegin', '<div data-testid="row-10"><button>打开</button></div>')
          submit.disabled = true
          const validate = document.createElement('button')
          validate.dataset.testid = 'validate'
          validate.textContent = '校验'
          validate.onclick = () => setTimeout(() => submit.disabled = false, 180)
          row.append(validate)
        }
        if (location.hash === '#/query') {
          const opener = document.querySelector('[data-testid="open-dialog"]')
          opener.disabled = true
          function read(operationName) {
            return fetch('/api/v2/graphql?session=do-not-log&view=late', {
              method: 'POST', headers: {'Content-Type': 'application/json', 'X-Debug': 'private-header'},
              body: JSON.stringify({ operationName, variables: { page: 2, private: 'sensitive-body' } }),
            }).then(r => r.json()).catch(() => ({}))
          }
          Promise.all([read('Flags'), read('Orders')]).then(([flags, orders]) => {
            if (flags.active && orders.data?.rows?.[0]?.id === 83) opener.disabled = false
          })
        }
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

  it('resolves a repeated control inside one row and waits for real enabled and disabled state', async () => {
    const button = { kind: 'role', value: 'button', name: '打开' } as const
    const scoped = { ...button, within: { kind: 'testId', value: 'row-42' } } as const
    const base = { version: 1, targetKey: 'smoke.dialog.title', route: '/scoped' } as const
    const first = { type: 'stage', id: '核对' } as const
    await expect(collector.executePlan({
      ...base, steps: [first, { type: 'click', locator: button, timeoutMs: 500 }],
    })).rejects.toMatchObject({
      code: 'plan_step_failed', details: {
        stageId: '核对', stageStep: 1, completedStages: [], locatorState: { matches: 2, disabled: 1, visible: 2 },
      },
    })
    expect(collector.isBlank()).toBe(true)
    const evidence = await collector.executePlan({
      ...base, steps: [
        first, { type: 'waitForLocator', locator: scoped, state: 'disabled', timeoutMs: 750 },
        { type: 'click', locator: { kind: 'testId', value: 'validate' } },
        { type: 'waitForLocator', locator: scoped, state: 'enabled', timeoutMs: 1_000 },
        { type: 'stage', id: 'open' }, { type: 'click', locator: scoped },
        { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 1_000 },
      ],
    })
    expect(evidence).toMatchObject({ stageId: 'open', key: 'smoke.dialog.title', text: '采集烟测' })
    expect(collector.isBlank()).toBe(true)
  })

  it('starts a routed staged plan from a clean view even without initial request rules', async () => {
    await collector.open('/')
    await collector.activePage.getByTestId('open-dialog').click()
    expect(await collector.activePage.locator('#dialog').isVisible()).toBe(true)
    const result = await collector.executePlan({
      version: 1, route: '/', targetKey: 'smoke.open',
      steps: [
        { type: 'stage', id: 'fresh' },
        { type: 'waitForLocator', state: 'hidden', locator: { kind: 'css', value: '#dialog' }, timeoutMs: 800 },
        { type: 'waitForKey', key: 'smoke.open' }, { type: 'capture' },
      ],
    })
    expect(result.stageId).toBe('fresh')
  })

  it('advances a continuously polled job to its next response without waiting for network silence', async () => {
    const url = '/api/job'
    const result = await collector.executePlan({
      version: 1, route: '/polling', targetKey: 'smoke.dialog.title', timeoutMs: 6_000,
      steps: [
        { type: 'stage', id: 'processing', mocks: [
          { id: 'running', method: 'GET', url, delayMs: 300, body: { status: 'RUNNING' } },
        ] },
        { type: 'waitForMock', id: 'running', count: 2 },
        { type: 'stage', id: 'completed', mocks: [
          { id: 'done', method: 'GET', url, body: { status: 'DONE' } },
        ] },
        { type: 'waitForMock', id: 'done' }, { type: 'waitForKey', key: 'smoke.dialog.title' }, { type: 'capture' },
      ],
    })
    expect(result.stageId).toBe('completed')
    expect(result.mockHits?.[0]?.count).toBeGreaterThanOrEqual(2)
    expect(result.mockHits?.[1]?.count).toBeGreaterThanOrEqual(1)
  })

  it.each([
    ['missing.key', 0, 0, []],
    ['smoke.dialog.confirm', 1, 0, ['aria-label']],
    ['offscreen.key', 1, 1, []],
  ] as const)('reports absent, hidden and offscreen markers for %s', async (key, mounted, visible, attributes) => {
    await expect(collector.executePlan({
      version: 1, route: '/', targetKey: 'smoke.dialog.title',
      // Held inputs suppress automatic scrolling so the offscreen case stays out of view.
      steps: [{ type: 'stage', id: 'closed' }, { type: 'keyDown', key: 'Shift' },
        { type: 'waitForKey', key, timeoutMs: 200 }, { type: 'keyUp', key: 'Shift' }],
    })).rejects.toMatchObject({
      code: 'key_not_found', details: {
        targetState: { key, mounted, visible, inViewport: 0, attributes },
        visibleKeys: expect.arrayContaining(['smoke.open']),
      },
    })
  })

  it('keeps the original failure and marker diagnostics when the browser is slow to return a snapshot', async () => {
    const page = collector.activePage
    const evaluate = page.evaluate
    let delayed = false
    const slow = vi.spyOn(page, 'evaluate').mockImplementation(async (...args: unknown[]) => {
      const result = await Reflect.apply(evaluate, page, args)
      if (result?.targetState?.key === 'missing.slow') {
        delayed = true
        await new Promise(resolve => setTimeout(resolve, 650))
      }
      return result
    })
    try {
      await expect(collector.executePlan({
        version: 1, route: '/', targetKey: 'missing.slow',
        steps: [{ type: 'stage', id: 'slow' }, { type: 'waitForKey', key: 'missing.slow', timeoutMs: 200 }],
      })).rejects.toMatchObject({
        code: 'key_not_found', details: {
          targetState: { key: 'missing.slow', mounted: 0 }, visibleKeys: expect.arrayContaining(['smoke.open']),
        },
      })
      expect(delayed).toBe(true)
    } finally { slow.mockRestore() }
  })

  it('rejects an incomplete stage before switching data and ignores all future rules', async () => {
    const checkpoint = vi.fn(async () => undefined)
    const before = await readdir(artifactDir)
    await expect(collector.executePlan({
      version: 1, route: '/', targetKey: 'smoke.open',
      steps: [
        { type: 'stage', id: 'entry', mocks: [{ id: 'missing', url: '/api/no-such-query' }] },
        { type: 'waitForKey', key: 'smoke.open' },
        { type: 'stage', id: 'future', mocks: [{ id: 'later', url: '/api/next' }] },
        { type: 'capture' },
      ],
    }, 'agent', checkpoint)).rejects.toMatchObject({
      code: 'mock_not_matched', details: {
        stageId: 'entry', failedStep: { index: 3, type: 'stage' }, completedStages: [],
        visibleKeys: expect.arrayContaining(['smoke.open']), missingMockIds: ['missing'], mockHits: [{ id: 'missing', count: 0 }],
      },
    })
    expect(checkpoint).not.toHaveBeenCalled()
    expect(await readdir(artifactDir)).toEqual(before)
  })

  it('keeps a shared once rule consumed across stages and gives local overrides priority on the same URL', async () => {
    const url = '/api/flags'
    const route = '/#/data'
    const evidence = await collector.executePlan({
      version: 1, route, targetKey: 'smoke.dialog.title',
      mocks: [
        { id: 'shared', url, body: { enabled: false }, once: true },
        { id: 'fallback', url, body: { enabled: false }, optional: true },
      ],
      steps: [
        { type: 'stage', id: 'entry' }, { type: 'goto', path: route },
        { type: 'waitForMock', id: 'shared' },
        { type: 'stage', id: 'change', mocks: [{ id: 'changed', url, body: { enabled: true } }] },
        { type: 'reload' }, { type: 'waitForMock', id: 'changed', timeoutMs: 1_000 },
        { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 1_000 },
        { type: 'stage', id: 'done' }, { type: 'capture' },
      ],
    })
    expect(evidence.mockHits).toEqual([{ id: 'shared', count: 1 }, { id: 'fallback', count: 0 }, { id: 'changed', count: 1 }])
  })

  it('bounds the whole staged run, discards the primary frame on timeout and restores ordinary collection', async () => {
    const before = await readdir(artifactDir)
    await expect(collector.executePlan({
      version: 1, route: '/', targetKey: 'smoke.open', timeoutMs: 1_500,
      steps: [
        { type: 'stage', id: 'first' }, { type: 'waitForKey', key: 'smoke.open' },
        { type: 'stage', id: 'second' }, { type: 'capture' }, { type: 'wait', milliseconds: 3_000 },
      ],
    })).rejects.toMatchObject({ code: 'plan_deadline', details: { stageId: 'second', completedStages: ['first'], deadlineMs: 1_500 } })
    expect(await readdir(artifactDir)).toEqual(before)
    expect(collector.isBlank()).toBe(true)
    await collector.open('/')
    expect((await collector.captureDeterministic('smoke.open')).stageId).toBeUndefined()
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

  it('uses two POST operations on one endpoint, then explores a live control without prescribed clicks', async () => {
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route: '/#/query',
      mocks: [
        { id: 'orders', url: '/api/*/graphql', method: 'POST', query: { view: 'late' },
          requestBody: { operationName: 'Orders', variables: { page: 2 } },
          body: { data: { rows: [{ id: 83 }] } }, delayMs: 100 },
        { id: 'flags', url: '/api/v2/graphql?view=late', requestBody: { operationName: 'Flags' }, body: { active: true } },
        { id: 'cached', url: '/api/cache', optional: true },
      ],
      steps: [
        { type: 'waitForMock', id: 'orders', timeoutMs: 2_000 },
        { type: 'waitForLocator', locator: { kind: 'css', value: '[data-testid="open-dialog"]:enabled' } },
        { type: 'explore', maxSteps: 3 },
      ],
    })
    expect(evidence.mockHits).toEqual([{ id: 'orders', count: 1 }, { id: 'flags', count: 1 }, { id: 'cached', count: 0 }])
    expect(evidence).toMatchObject({ key: 'smoke.dialog.title', binding: 'marker', text: '采集烟测' })
  })

  it('returns bounded request diagnostics and failed step without leaking query/body/header values', async () => {
    const error = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route: '/#/query',
      mocks: [
        { id: 'wrong', url: '/api/v2/graphql', requestBody: { operationName: 'Other' } },
        { id: 'fallback', url: '/api/v2/graphql', body: {} },
      ],
      steps: [{ type: 'waitForMock', id: 'wrong', timeoutMs: 400 }],
    }).catch(error => error)
    expect(error).toMatchObject({
      code: 'mock_not_matched',
      details: {
        failedStep: { index: 1, type: 'waitForMock' },
        mockHits: [{ id: 'wrong', count: 0 }, { id: 'fallback', count: 2 }],
        requests: expect.arrayContaining([expect.objectContaining({
          method: 'POST', path: '/api/v2/graphql', matched: 'fallback', misses: [{ id: 'wrong', reason: 'requestBody' }],
        })]),
      },
    })
    expect(JSON.stringify(error.details)).not.toMatch(/do-not-log|sensitive-body|private-header/)
  })

  it('runs a coordinate gesture against a real control and refuses a covered target', async () => {
    const locator = { kind: 'testId' as const, value: 'open-dialog' }
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', route: '/',
      steps: [{ type: 'clickAt', locator, position: { x: 8, y: 8 } }],
    })
    expect(evidence.key).toBe('smoke.dialog.title')
    await collector.activePage.locator('#confirm').evaluate((node: HTMLDialogElement) => node.showModal())
    await expect(collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title',
      steps: [{ type: 'clickAt', locator, position: { x: 8, y: 8 } }],
    })).rejects.toMatchObject({ code: 'plan_step_failed', details: { failedStep: { index: 1, type: 'clickAt' } } })
  })

  const moving = { version: 1, targetKey: 'smoke.dialog.title', route: '/moving' } as const
  const board = { kind: 'css', value: 'canvas' } as const
  const down = { type: 'mouseDown', locator: board } as const
  const move = { type: 'mouseMove', deltaX: 80, steps: 5 } as const
  const up = { type: 'mouseUp' } as const
  const drag = { type: 'drag', locator: board, to: { x: 340, y: 80 } } as const

  it('screenshots the primary marker while pressed, before moving away and releasing', async () => {
    await collector.open('/moving')
    const page = collector.activePage
    const canvas = page.locator('canvas')
    const screenshot = page.screenshot.bind(page)
    const frames: string[] = []
    const spy = vi.spyOn(page, 'screenshot').mockImplementation(async options => {
      frames.push(await canvas.evaluate(el => el.dataset.pressed + ':' + el.ownerDocument.querySelector('#dialog')!.hasAttribute('hidden')))
      return screenshot(options)
    })
    const checkpoint = vi.fn(async () => {
      expect(await canvas.getAttribute('data-pressed')).toBe('yes')
      expect(await page.locator('#dialog').isVisible()).toBe(true)
    })
    try {
      const evidence = await collector.executePlan({
        ...moving,
        steps: [down, move, { type: 'waitForKey', key: moving.targetKey, timeoutMs: 800 },
          { type: 'capture' }, { type: 'mouseMove', locator: board, position: { x: 405, y: 40 } }, up],
      }, 'agent', checkpoint)
      expect(evidence).toMatchObject({ key: moving.targetKey, binding: 'marker', text: '采集烟测', source: 'agent' })
      expect(createHash('sha256').update(await readFile(evidence.screenshotPath)).digest('hex')).toBe(evidence.screenshotSha256)
      expect(frames).toEqual(['yes:false'])
      expect(checkpoint).toHaveBeenCalled()
      expect(await canvas.getAttribute('data-pressed')).toBe('no')
      expect(await page.locator('#dialog').isVisible()).toBe(false)
    } finally { spy.mockRestore() }
  })

  it('probes the held frame for drag, explore and manual plans and still captures post-drop keys', async () => {
    await collector.open('/moving')
    for (const step of [drag, { type: 'explore', maxSteps: 1 } as const]) {
      const evidence = await collector.executePlan({
        ...moving, steps: [step, { type: 'waitForKey', key: moving.targetKey, timeoutMs: 350 }, { type: 'capture' }],
      })
      expect(evidence.key).toBe(moving.targetKey)
      expect(await collector.activePage.locator('#dialog').isVisible()).toBe(false)
    }
    const manual = await collector.executePlan({ ...moving, steps: [down, move, up] }, 'manual')
    expect(manual).toMatchObject({ key: moving.targetKey, source: 'manual' })
    const released = await collector.executePlan({
      ...moving, targetKey: 'hidden.key', steps: [{ type: 'reload' }, drag, { type: 'waitForKey', key: 'hidden.key', timeoutMs: 500 }],
    })
    expect(released.key).toBe('hidden.key')
    expect(await collector.activePage.locator('canvas').getAttribute('data-pressed')).toBe('no')
  })

  it('retries after release when the automatic drag probe loses an animating target', async () => {
    await collector.open('/moving')
    const page = collector.activePage
    await page.locator('canvas').evaluate(canvas => {
      const hint = document.querySelector<HTMLElement>('#dialog')!
      hint.hidden = true
      canvas.addEventListener('pointerup', () => { hint.hidden = false }, { once: true })
    })
    const screenshot = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
      const bytes = await screenshot(options)
      await page.locator('#dialog').evaluate(el => { el.setAttribute('hidden', '') })
      return bytes
    })
    try {
      const evidence = await collector.executePlan({ ...moving, steps: [drag] })
      expect(evidence.key).toBe(moving.targetKey)
      expect(spy).toHaveBeenCalledTimes(2)
    } finally { spy.mockRestore() }
  })

  it('releases on failed held waits and screenshot errors, preserving the failed step and the next plan', async () => {
    await collector.open('/moving')
    const page = collector.activePage
    const canvas = page.locator('canvas')
    await expect(collector.executePlan({
      ...moving, steps: [down, move, { type: 'waitForKey', key: 'offscreen.key', timeoutMs: 200 }, up],
    })).rejects.toMatchObject({ code: 'key_not_found', details: { failedStep: { index: 3, type: 'waitForKey' } } })
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    expect(await canvas.getAttribute('data-pressed')).toBe('no')
    const spy = vi.spyOn(page, 'screenshot').mockRejectedValueOnce(new Error('unable to capture held frame'))
    try {
      await expect(collector.executePlan({
        ...moving, steps: [down, move, { type: 'capture' }, up],
      })).rejects.toMatchObject({ code: 'capture_timeout', details: { failedStep: { index: 3, type: 'capture' } } })
    } finally { spy.mockRestore() }
    expect(await canvas.getAttribute('data-pressed')).toBe('no')
    expect(await page.locator('#dialog').isVisible()).toBe(false)
    const retry = await collector.executePlan({ ...moving, steps: [down, move, { type: 'capture' }, up] })
    expect(retry.key).toBe(moving.targetKey)
  })

  it.each(['hover', 'focus', 'click'] as const)('captures temporary %s content before a later step hides it', async type => {
    await collector.open('/temporary-' + type)
    const page = collector.activePage
    await page.mouse.move(0, 0)
    await page.evaluate(() => {
      const trigger = document.querySelector('button')!
      const panel = document.querySelector<HTMLElement>('#dialog')!
      const other = document.querySelector<HTMLElement>('#plain')!
      trigger.onmouseenter = () => { panel.hidden = false }
      trigger.onfocus = () => { panel.hidden = false }
      trigger.onmouseleave = () => { panel.hidden = true }
      trigger.onblur = () => { panel.hidden = true }
      other.onclick = () => { panel.hidden = true }
    })
    const targetKey = 'smoke.dialog.title'
    const locator = { kind: 'testId', value: 'open-dialog' } as const
    const other = { kind: 'css', value: '#plain' } as const
    const evidence = await collector.executePlan({
      version: 1, targetKey,
      steps: [
        { type, locator }, { type: 'waitForKey', key: targetKey, timeoutMs: 800 }, { type: 'capture' },
        type === 'focus' ? { type: 'blur', locator } : { type, locator: other },
      ],
    })
    expect(evidence).toMatchObject({ key: targetKey, text: '采集烟测', source: 'agent' })
    expect(await page.locator('#dialog').isVisible()).toBe(false)
    expect((await readFile(evidence.screenshotPath)).length).toBeGreaterThan(0)
  })

  it('automatically captures a short-lived notification before waiting for a quiet page', async () => {
    await collector.open('/toast')
    const page = collector.activePage
    await page.getByTestId('open-dialog').evaluate(button => {
      const toast = document.querySelector<HTMLElement>('#dialog')!
      toast.setAttribute('role', 'status')
      button.addEventListener('click', () => setTimeout(() => { toast.hidden = true }, 850))
    })
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', steps: [{ type: 'explore', maxSteps: 1 }],
    })
    expect(evidence).toMatchObject({ key: 'smoke.dialog.title', binding: 'marker' })
    await page.locator('#dialog').waitFor({ state: 'hidden', timeout: 1500 })
    expect((await readFile(evidence.screenshotPath)).length).toBeGreaterThan(0)
  })

  it('a pending mock cannot authorize a background Key under the loading mask', async () => {
    await collector.open('/busy')
    const before = await readdir(artifactDir)
    await collector.activePage.getByTestId('open-dialog').evaluate(button => {
      button.addEventListener('click', () => {
        const mask = document.createElement('div')
        mask.className = 'el-loading-mask'
        mask.style.cssText = 'position:fixed;inset:0;z-index:100;background:white'
        document.body.append(mask)
        void fetch('/report').catch(() => {}).finally(() => mask.remove())
      })
    })
    await expect(collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title', mocks: [{ id: 'report', url: '/report', delayMs: 1500 }],
      steps: [
        { type: 'click', locator: { kind: 'testId', value: 'open-dialog' } },
        { type: 'waitForMockPending', id: 'report', timeoutMs: 700 },
        { type: 'capture' }, { type: 'waitForMock', id: 'report' },
      ],
    })).rejects.toMatchObject({ code: 'loading_overlay_timeout', details: { failedStep: { index: 3 } } })
    expect(await readdir(artifactDir)).toEqual(before)
  })

  it('does not persist a loading screenshot if the application cancels the delayed request', async () => {
    await collector.open('/aborted')
    const before = await readdir(artifactDir)
    const page = collector.activePage
    await page.getByTestId('open-dialog').evaluate(button => {
      const controller = new AbortController()
      button.addEventListener('click', () => { void fetch('/report', { signal: controller.signal }).catch(() => {}) })
      document.querySelector('#plain')!.addEventListener('click', () => controller.abort())
    })
    const spy = vi.spyOn(page, 'screenshot')
    try {
      await expect(collector.executePlan({
        version: 1, targetKey: 'smoke.dialog.title', mocks: [{ id: 'report', url: '/report', delayMs: 1800 }],
        steps: [
          { type: 'click', locator: { kind: 'testId', value: 'open-dialog' } },
          { type: 'waitForMockPending', id: 'report', timeoutMs: 700 }, { type: 'capture' },
          { type: 'click', locator: { kind: 'css', value: '#plain' } },
          { type: 'waitForMock', id: 'report', timeoutMs: 3000 },
        ],
      })).rejects.toMatchObject({ code: 'mock_not_matched', details: { mockHits: [{ id: 'report', count: 0 }] } })
      expect(spy).toHaveBeenCalledOnce()
      expect(await readdir(artifactDir)).toEqual(before)
    } finally { spy.mockRestore() }
  })

  it('discards the primary frame if a later required plan step fails', async () => {
    await collector.open('/failure-after-checkpoint')
    const before = await readdir(artifactDir)
    await expect(collector.executePlan({
      version: 1, targetKey: 'smoke.open',
      steps: [{ type: 'capture' }, { type: 'waitForKey', key: 'unavailable', timeoutMs: 150 }],
    })).rejects.toMatchObject({ code: 'key_not_found', details: { failedStep: { index: 2 } } })
    expect(await readdir(artifactDir)).toEqual(before)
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

  it('extends just one matching display timer, retaining callbacks and real browser time', async () => {
    await collector.open('/timer')
    const page = collector.activePage
    const button = page.getByTestId('open-dialog')
    await button.evaluate(el => {
      const original = window.setTimeout
      el.addEventListener('click', () => {
        window.setTimeout(() => { el.dataset.short = 'passed' }, 55)
        window.setTimeout((value: string) => {
          document.querySelector<HTMLElement>('#dialog')!.hidden = true
          el.dataset.received = value
        }, 115, 'yes')
        el.dataset.restored = String(original === window.setTimeout)
        window.setTimeout(() => { el.dataset.ordinary = 'passed' }, 115)
      })
    })
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title',
      steps: [
        { type: 'extendTimer', fromMs: 115, toMs: 2000 },
        { type: 'click', locator: { kind: 'testId', value: 'open-dialog' } },
        { type: 'wait', milliseconds: 250 }, { type: 'waitForKey', key: 'smoke.dialog.title', timeoutMs: 500 },
        { type: 'capture' },
      ],
    })
    expect(evidence.text).toBe('采集烟测')
    expect(await button.evaluate(el => ({ ...el.dataset }))).toMatchObject({ short: 'passed', ordinary: 'passed', restored: 'true' })
    await page.locator('#dialog').waitFor({ state: 'hidden', timeout: 3_000 })
    expect(await button.getAttribute('data-received')).toBe('yes')
  })

  it('rejects an unmatched timer and restores setTimeout after an earlier failed step', async () => {
    await collector.open('/timer-miss')
    const page = collector.activePage
    const original = await page.evaluateHandle(() => window.setTimeout)
    const before = await readdir(artifactDir)
    try {
      for (const found of [true, false]) {
        await expect(collector.executePlan({
          version: 1, targetKey: 'smoke.dialog.title', steps: [
            { type: 'extendTimer', fromMs: 1717, toMs: 3000 },
            { type: 'click', locator: { kind: 'testId', value: 'open-dialog' } },
            { type: 'waitForKey', key: found ? 'smoke.dialog.title' : 'missing', timeoutMs: 160 },
            { type: 'capture' },
          ],
        })).rejects.toMatchObject({ code: found ? 'timer_not_matched' : 'key_not_found' })
        expect(await original.evaluate(fn => fn === window.setTimeout)).toBe(true)
      }
      expect(await readdir(artifactDir)).toEqual(before)
    } finally { await original.dispose() }
  })

  it('waits out a sliding dialog on the original marker without repeating the click', async () => {
    await collector.open('/slide-in')
    const page = collector.activePage
    const button = page.getByTestId('open-dialog')
    await button.evaluate(el => {
      el.addEventListener('click', () => {
        el.dataset.clicks = String(Number(el.dataset.clicks ?? 0) + 1)
        document.querySelector('#dialog')!.animate([
          { transform: 'translateY(110px)' }, { transform: 'translateY(0)' },
        ], { duration: 380, fill: 'forwards' })
      })
    })
    const evidence = await collector.executePlan({
      version: 1, targetKey: 'smoke.dialog.title',
      steps: [
        { type: 'click', locator: { kind: 'testId', value: 'open-dialog' } },
        { type: 'waitForKey', key: 'smoke.dialog.title' }, { type: 'capture' },
      ],
    })
    expect(await button.getAttribute('data-clicks')).toBe('1')
    expect(evidence.rect).toEqual(await page.locator('#target').boundingBox())
    expect(evidence).not.toHaveProperty('markerId')
    expect(await page.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
  })

  it('discards a frame if another node takes its place with the same key, text and position', async () => {
    await collector.open('/replacement')
    const page = collector.activePage
    await page.getByTestId('open-dialog').click()
    const before = await readdir(artifactDir)
    const original = await page.locator('#target').boundingBox()
    const screenshot = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
      const bytes = await screenshot(options)
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('#target')!.hidden = true
        document.querySelector<HTMLElement>('#other')!.hidden = false
      })
      return bytes
    })
    try {
      await expect(collector.capture({ key: 'smoke.dialog.title' })).rejects.toMatchObject({ code: 'target_changed' })
      expect(await page.locator('#other').boundingBox()).toEqual(original)
      expect(spy).toHaveBeenCalledOnce()
      expect(await readdir(artifactDir)).toEqual(before)
      expect(await page.locator('[data-collect-i18n-capture-marker]').count()).toBe(0)
    } finally { spy.mockRestore() }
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

  it('accepts rotation of an existing distant spinner but still rejects one covering the key', async () => {
    await collector.open('/rotating')
    const page = collector.activePage
    const key = 'smoke.open'
    const target = await collector.waitForKey(key, 1_000)
    await page.evaluate(() => {
      const spinner = document.createElement('div')
      spinner.className = 'el-icon is-loading'
      spinner.style.cssText = 'position:fixed;width:22px;height:22px;top:40px;right:30px;z-index:100;background:green'
      document.body.append(spinner)
    })
    const spinner = page.locator('.el-icon.is-loading')
    const screenshot = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementation(async options => {
      await spinner.evaluate(el => { (el as HTMLElement).style.transform = (el as HTMLElement).style.transform ? '' : 'rotate(45deg)' })
      return screenshot(options)
    })
    try {
      expect(await collector.capture(target)).toMatchObject({ key })
      expect(spy).toHaveBeenCalledOnce()
      await spinner.evaluate((el, box) => {
        const style = (el as HTMLElement).style
        style.left = box.x + box.width / 2 - 11 + 'px'
        style.top = box.y + box.height / 2 - 11 + 'px'
      }, target.rect)
      await expect(collector.capture(target)).rejects.toMatchObject({ code: 'loading_overlay_timeout' })
      expect(spy).toHaveBeenCalledOnce()
    } finally { spy.mockRestore() }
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

  it('annotates the requested accessible attribute only, without affecting role locators', async () => {
    await collector.open('/')
    const page = collector.activePage
    await page.locator('#confirm').evaluate(element => (element as HTMLDialogElement).showModal())
    const button = page.getByRole('button', { name: '确定', exact: true })
    const expected = [
      { attribute: 'aria-label', text: '确定' },
      { attribute: 'aria-description', text: '保存 <b>当前</b> 订单' },
    ]
    const frames: unknown[] = []
    const capture = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementation(async options => {
      const frame = await page.evaluate(() => {
        const notes = document.querySelectorAll<HTMLElement>('[data-collect-i18n-attribute]')
        const note = notes[0]
        return {
          count: notes.length, tag: note?.firstElementChild?.textContent, text: note?.lastElementChild?.textContent,
          hiddenFromAT: !!note?.closest('[aria-hidden=true]'), markup: !!note?.querySelector('b'),
          inModalLayer: !!note?.closest(':popover-open'), painted: note?.checkVisibility(),
        }
      })
      frames.push({ ...frame, namedButtons: await button.count() })
      return capture(options)
    })
    try {
      const keys = ['smoke.dialog.confirm', 'smoke.dialog.confirm.description']
      const captures = await collector.captureBatch(keys, 'agent')
      expect(captures.map(item => item.evidence)).toMatchObject(expected)
      expect(frames).toEqual(expected.map(({ attribute, text }) => ({
        count: 1, tag: attribute, text, hiddenFromAT: true, markup: false,
        inModalLayer: true, painted: true, namedButtons: 1,
      })))
      expect(captures[0]!.evidence.screenshotSha256).not.toBe(captures[1]!.evidence.screenshotSha256)
      expect(await button.getAttribute('aria-label')).toBe('确定')
      expect(await button.getAttribute('aria-description')).toBe(expected[1]!.text)
      expect(await page.locator('[data-collect-i18n-attribute]').count()).toBe(0)
      await button.click({ timeout: 1_000 })
    } finally { spy.mockRestore() }
  })

  it('keeps a long attribute name readable and avoids nearby copy when there is space', async () => {
    await collector.open('/')
    const page = collector.activePage
    await page.locator('#confirm').evaluate(element => {
      const dialog = element as HTMLDialogElement
      dialog.show()
      const button = dialog.querySelector('button')!
      button.style.cssText = 'position:fixed;left:180px;top:180px;width:24px;height:24px'
      const adjacent = dialog.querySelector('p')!
      adjacent.style.cssText = 'position:fixed;left:0;top:208px;width:100%;height:44px;margin:0'
    })
    const capture = page.screenshot.bind(page)
    let placement: { top: number; bottom: number; tagHeight: number } | undefined
    const spy = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
      placement = await page.evaluate(() => {
        const note = document.querySelector<HTMLElement>('[data-collect-i18n-attribute="aria-description"]')!
        const { top, bottom } = note.getBoundingClientRect()
        return { top, bottom, tagHeight: note.firstElementChild!.getBoundingClientRect().height }
      })
      return capture(options)
    })
    try {
      await collector.captureDeterministic('smoke.dialog.confirm.description')
      expect(placement?.top).toBeGreaterThan(0)
      expect(placement?.bottom).toBeLessThanOrEqual(208)
      expect(placement?.tagHeight).toBe(22)
    } finally { spy.mockRestore() }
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
      const note = document.querySelector<HTMLElement>('[data-collect-i18n-capture-marker] [data-collect-i18n-attribute="title"]')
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
      expect(await page.locator('[data-collect-i18n-capture-marker], [data-collect-i18n-attribute="title"]').count()).toBe(0)

      await button.evaluate(element => element.addEventListener('mouseenter', () => {
        document.querySelector<HTMLElement>('#confirm [role=tooltip]')!.hidden = false
      }))
      await button.hover()
      const tooltip = await collector.capture({ key }, 'agent')
      expect(tooltip.text).toBe('保存副本并分享')
      expect(frames[1]).toBeNull()
    } finally { spy.mockRestore() }
  })

  it.each([
    ['smoke.icon.tip', 'update-title'],
    ['smoke.dialog.confirm', 'update-name'],
  ] as const)('discards the annotation if %s changes during capture', async (key, eventName) => {
    await collector.open('/')
    const page = collector.activePage
    await page.locator('#confirm').evaluate(dialog => (dialog as HTMLDialogElement).showModal())
    const before = await readdir(artifactDir)
    const screenshot = page.screenshot.bind(page)
    const spy = vi.spyOn(page, 'screenshot').mockImplementationOnce(async options => {
      const bytes = await screenshot(options)
      await page.locator('#confirm button').dispatchEvent(eventName)
      return bytes
    })
    try {
      await expect(collector.capture({ key })).rejects.toMatchObject({ code: 'target_changed' })
      expect(await readdir(artifactDir)).toEqual(before)
      expect(await page.locator('[data-collect-i18n-attribute]').count()).toBe(0)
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

  it('explores past persistent menus without activating payments, submitters or nested destructive controls', async () => {
    await collector.open('/')
    const page = collector.activePage
    const sweep = async (html: string) => {
      await page.setContent(`<output></output>${html}`)
      for (let i = 0; i < 6; i++) {
        if (!await collector.interactionSweepStep()) break
      }
      return page.locator('output').textContent()
    }
    expect.soft(await sweep(`
      <form onsubmit="event.preventDefault(); document.querySelector('output').textContent += 'submit'">
        <button type="submit"><span aria-haspopup="dialog">查看详情</span>提交</button>
      </form>
      <button onclick="document.querySelector('output').textContent += 'pay'">付款</button>
    `)).toBe('')
    expect.soft(await sweep(`
      <dialog open>
        <button aria-label="删除" onclick="document.querySelector('output').textContent += 'delete'">
          <span aria-haspopup="dialog">详情</span>
        </button>
      </dialog>
    `)).toBe('')
    expect(await sweep(`
      <nav role="menu"><div role="menuitem">管理</div></nav>
      <button aria-haspopup="dialog" onclick="document.querySelector('output').textContent += 'view'">查看详情</button>
    `)).toBe('view')
  })
})
