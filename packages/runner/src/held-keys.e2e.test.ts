import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { BrowserCollector } from './collector.js'

// Run the real scanner against a page served entirely by Playwright.
async function keyboardFixture() {
  const require = createRequire(import.meta.url)
  const { build } = require(require.resolve('esbuild', { paths: [require.resolve('tsup')] })) as {
    build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>
  }
  const bundle = await build({
    stdin: { resolveDir: fileURLToPath(new URL('../../', import.meta.url)), contents: `
      import { createKeyScanner } from './runtime/src/index.ts'
      import { appendKeyMarker } from './marker/src/index.ts'
      const board = document.querySelector('canvas')
      const hint = document.querySelector('#hint')
      const log = document.querySelector('output')
      hint.textContent = appendKeyMarker('按住移动', 'board.hint')
      createKeyScanner()
      document.onkeydown = event => {
        if (!event.isTrusted || event.repeat) return
        log.value += '+' + event.code
        if (event.code === 'Space' && event.target === board) {
          event.preventDefault()
          hint.hidden = false
        }
      }
      document.onkeyup = event => {
        if (!event.isTrusted) return
        log.value += '-' + event.code
        hint.hidden = true
      }
      board.onpointerdown = event => {
        board.setPointerCapture(event.pointerId)
        log.value += '+mouse'
      }
      board.onpointermove = event => {
        if (event.isTrusted && (event.ctrlKey || (event.buttons === 1 && event.shiftKey))) hint.hidden = false
      }
      board.onpointerup = event => {
        log.value += event.shiftKey ? '-mouse(Shift)' : '-mouse'
        hint.hidden = true
      }
    ` },
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022',
    alias: { '@collect-i18n/marker': fileURLToPath(new URL('../../marker/src/index.ts', import.meta.url)) },
  })
  return `<!doctype html><meta charset="utf-8">
    <canvas tabindex="0" width="400" height="180"></canvas><p hidden id="hint"></p><output hidden></output>
    <script>${bundle.outputFiles[0]!.text}</script>`
}

describe('headless captures with a held keyboard key', () => {
  const url = 'http://127.0.0.1/keyboard'
  const plan = { version: 1, targetKey: 'board.hint' } as const
  const locator = { kind: 'css', value: 'canvas' } as const
  const space = { type: 'keyDown', key: 'Space', locator } as const
  const releaseSpace = { type: 'keyUp', key: 'Space' } as const
  const shift = { type: 'keyDown', key: 'Shift' } as const
  const releaseShift = { type: 'keyUp', key: 'Shift' } as const
  const down = { type: 'mouseDown', locator } as const
  const move = { type: 'mouseMove', deltaX: 80, steps: 5 } as const
  const up = { type: 'mouseUp' } as const
  let collector: BrowserCollector
  let root = ''

  beforeAll(async () => {
    const body = await keyboardFixture()
    root = await mkdtemp(join(tmpdir(), 'collect-held-keys-'))
    collector = new BrowserCollector({
      baseUrl: 'http://127.0.0.1', artifactDir: root, userDataDir: join(root, 'profile'),
      viewport: { width: 800, height: 600 }, channel: 'chrome', loadingClearWaitMs: 100,
    })
    await collector.start()
    await collector.activePage.route(url, route => route.fulfill({ contentType: 'text/html', body }))
  })

  beforeEach(async () => {
    await collector.activePage.goto(url)
    expect(await collector.captureVisibleTargets([plan.targetKey])).toEqual([])
  })

  afterAll(async () => {
    await collector?.close()
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('does not send Space to the previous button when a canvas cannot receive focus', async () => {
    const page = collector.activePage
    await page.evaluate(() => {
      const button = document.body.appendChild(document.createElement('button'))
      button.onclick = () => { document.querySelector('output')!.textContent += 'clicked' }
      button.focus()
      document.querySelector('canvas')!.removeAttribute('tabindex')
    })
    await expect(collector.executePlan({ ...plan, steps: [space, releaseSpace] })).rejects.toMatchObject({
      code: 'plan_step_failed', details: { failedStep: { index: 1, type: 'keyDown' } },
    })
    expect(await page.locator('output').textContent()).toBe('')
  })

  it('focuses the canvas, then captures the hint automatically before Space is released', async () => {
    const evidence = await collector.executePlan({ ...plan, steps: [space, releaseSpace] })
    expect(evidence).toMatchObject({ key: plan.targetKey, binding: 'marker', text: '按住移动' })
    expect((await readFile(evidence.screenshotPath)).length).toBeGreaterThan(0)
    expect(await collector.activePage.locator('output').textContent()).toBe('+Space-Space')
    expect(await collector.activePage.locator('#hint').isVisible()).toBe(false)
  })

  it.each([true, false])('captures a Shift drag and releases in reverse order (explicit capture=%s)', async explicit => {
    const evidence = await collector.executePlan({
      ...plan, steps: [shift, down, move, { type: 'waitForKey', key: plan.targetKey, timeoutMs: 800 },
        ...(explicit ? [{ type: 'capture' } as const] : []), up, releaseShift],
    })
    expect(evidence.key).toBe(plan.targetKey)
    expect(await collector.activePage.locator('output').textContent()).toBe('+ShiftLeft+mouse-mouse(Shift)-ShiftLeft')
    expect(await collector.activePage.locator('#hint').isVisible()).toBe(false)
  })

  it('keeps a global Control key active through hover until the screenshot', async () => {
    const evidence = await collector.executePlan({
      ...plan, steps: [{ type: 'keyDown', key: 'Control' }, { type: 'hover', locator },
        { type: 'capture' }, { type: 'keyUp', key: 'Control' }],
    })
    expect(evidence.key).toBe(plan.targetKey)
    expect(await collector.activePage.locator('output').textContent()).toBe('+ControlLeft-ControlLeft')
    expect(await collector.activePage.locator('#hint').isVisible()).toBe(false)
  })

  it('releases both inputs after a failed wait and allows another plan on the same page', async () => {
    const page = collector.activePage
    await expect(collector.executePlan({
      ...plan, steps: [shift, down, move, { type: 'waitForKey', key: 'absent', timeoutMs: 200 }, up, releaseShift],
    })).rejects.toMatchObject({ code: 'key_not_found', details: { failedStep: { index: 4, type: 'waitForKey' } } })
    expect(await page.locator('output').textContent()).toBe('+ShiftLeft+mouse-mouse(Shift)-ShiftLeft')
    expect(await page.locator('#hint').isVisible()).toBe(false)
    const retry = await collector.executePlan({ ...plan, steps: [space, { type: 'capture' }, releaseSpace] })
    expect(retry.key).toBe(plan.targetKey)
    expect(await page.locator('output').textContent()).toBe('+ShiftLeft+mouse-mouse(Shift)-ShiftLeft+Space-Space')
  })

  it('releases the focused key even when the screenshot fails', async () => {
    const page = collector.activePage
    const spy = vi.spyOn(page, 'screenshot').mockRejectedValueOnce(new Error('screenshot failed'))
    try {
      await expect(collector.executePlan({
        ...plan, steps: [space, { type: 'capture' }, releaseSpace],
      })).rejects.toMatchObject({ code: 'capture_timeout', details: { failedStep: { index: 2, type: 'capture' } } })
    } finally { spy.mockRestore() }
    expect(await page.locator('output').textContent()).toBe('+Space-Space')
    expect(await page.locator('#hint').isVisible()).toBe(false)
  })

  it('discards a page with held inputs on plan deadline and starts the next page released', async () => {
    const limited = new BrowserCollector({
      baseUrl: 'http://127.0.0.1', artifactDir: root, userDataDir: join(root, 'deadline'),
      viewport: { width: 800, height: 600 }, channel: 'chrome', planTimeoutMs: 2_000,
    })
    try {
      await limited.start()
      const page = limited.activePage
      await page.setContent('<canvas width="400" height="200"></canvas>')
      await expect(limited.executePlan({
        ...plan, steps: [shift, down, { type: 'wait', milliseconds: 5000 }, up, releaseShift],
      })).rejects.toMatchObject({ code: 'plan_deadline', details: { failedStep: { type: 'wait' } } })
      expect(page.isClosed()).toBe(true)
      const fresh = limited.activePage
      await fresh.setContent('<output></output><script>document.onpointermove = e => document.querySelector("output").value = [e.buttons, e.shiftKey].join(",")</script>')
      await fresh.mouse.move(50, 50)
      expect(await fresh.locator('output').textContent()).toBe('0,false')
    } finally { await limited.close() }
  })

  it('recovers if keyDown fails after the browser has already received the event', async () => {
    const page = collector.activePage
    const press = page.keyboard.down.bind(page.keyboard)
    const spy = vi.spyOn(page.keyboard, 'down').mockImplementationOnce(async key => {
      await press(key)
      throw new Error('lost acknowledgement')
    })
    try {
      await expect(collector.executePlan({
        ...plan, steps: [space, releaseSpace],
      })).rejects.toMatchObject({ code: 'plan_step_failed', details: { failedStep: { index: 1, type: 'keyDown' } } })
    } finally { spy.mockRestore() }
    expect(await page.locator('output').textContent()).toBe('+Space-Space')
    expect(await page.locator('#hint').isVisible()).toBe(false)
  })
})
