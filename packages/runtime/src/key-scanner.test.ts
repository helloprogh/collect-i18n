import { afterEach, describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { encodeKeyMarker } from '@collect-i18n/marker'
import { createKeyScanner } from './key-scanner.js'

const doms: JSDOM[] = []
afterEach(() => {
  for (const dom of doms.splice(0)) dom.window.close()
})

function createDom(html: string): JSDOM {
  const dom = new JSDOM(html, { pretendToBeVisual: true })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', {
    configurable: true,
    value() { return [{ x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 32, width: 120, height: 32 }] },
  })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() { return { x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 32, width: 120, height: 32 } },
  })
  doms.push(dom)
  return dom
}

describe('Key DOM scanner', () => {
  it('does not trust markers in application data, URLs or skipped subtrees', async () => {
    const marker = encodeKeyMarker('not.ui')
    const dom = createDom(`<main data-label="${marker}"><a href="/${marker}" class="${marker}">link</a><script>${marker}</script><template><button>${marker}</button></template><noscript><span>${marker}</span></noscript><select><option value="${marker}">choice</option></select></main>`)
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.registry.getSnapshot()).toEqual([])
    scanner.scan(dom.window.document.querySelector('noscript span')!)
    expect(scanner.registry.getSnapshot()).toEqual([])
    scanner.destroy()
  })

  it('invalidates removed text markers synchronously and drops removed hosts', async () => {
    const dom = createDom('<main><button>' + encodeKeyMarker('save') + '</button></main>')
    const scanner = createKeyScanner({ document: dom.window.document })
    const button = dom.window.document.querySelector('button')!
    button.firstChild!.remove()
    expect(scanner.api.targets('save')).toEqual([]) // before MutationObserver flush
    await new Promise(resolve => dom.window.setTimeout(resolve, 0))
    expect(scanner.registry.get('save')).toBeUndefined()
    button.textContent = encodeKeyMarker('save')
    await new Promise(resolve => dom.window.setTimeout(resolve, 0))
    button.remove()
    await new Promise(resolve => dom.window.setTimeout(resolve, 0))
    expect(scanner.registry.get('save')).toBeUndefined()
    scanner.destroy()
  })

  it('does not mistake textarea default text for its current displayed value', () => {
    const dom = createDom('<textarea>' + encodeKeyMarker('old') + '</textarea>')
    const input = dom.window.document.querySelector('textarea')!
    input.value = encodeKeyMarker('new')
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.api.targets('old')).toEqual([])
    expect(scanner.api.targets('new')).toHaveLength(1)
    scanner.destroy()
  })

  it('uses live input values instead of stale value attributes', () => {
    const dom = createDom('<input value="' + encodeKeyMarker('old') + '">')
    const input = dom.window.document.querySelector('input')!
    input.value = encodeKeyMarker('new')
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.api.targets('old')).toEqual([])
    expect(scanner.api.targets('new')).toHaveLength(1)
    input.value = ''
    expect(scanner.api.targets('new')).toEqual([])
    input.value = encodeKeyMarker('typed')
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    expect(scanner.api.targets('typed')).toHaveLength(1)
    scanner.destroy()
  })

  it('excludes transparent ancestors and supports split text nodes', () => {
    const dom = createDom('<main style="opacity:0"><button></button></main>')
    const button = dom.window.document.querySelector('button')!
    const text = dom.window.document.createTextNode('保存' + encodeKeyMarker('save'))
    button.append(text)
    text.splitText(12)
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.registry.getSnapshot()).toHaveLength(1)
    expect(scanner.api.targets('save')).toEqual([])
    dom.window.document.querySelector('main')!.style.opacity = '1'
    expect(scanner.api.targets('save')).toHaveLength(1)
    scanner.destroy()
  })

  it('waits for keys and supports hidden snapshots without requiring visibility', async () => {
    const dom = createDom('<button hidden>' + encodeKeyMarker('save') + '</button>')
    const scanner = createKeyScanner({ document: dom.window.document })
    expect((await scanner.api.waitForTarget({ key: 'save' }, { requireVisible: false })).visible).toBe(false)
    const waiting = scanner.api.waitForKey('save', 1000)
    dom.window.document.querySelector('button')!.hidden = false
    expect((await waiting).key).toBe('save')
    await expect(scanner.api.waitForKey('missing', 1)).rejects.toThrow('Timed out')
    const pending = scanner.api.waitForKey('missing')
    scanner.destroy()
    await expect(pending).rejects.toThrow('destroyed')
    await expect(scanner.api.waitForKey('missing')).rejects.toThrow('destroyed')
  })

  it('associates text markers with their nearest host element', () => {
    const dom = createDom('<main><button>保存' + encodeKeyMarker('common.save') + '</button></main>')
    const scanner = createKeyScanner({ document: dom.window.document })
    const targets = scanner.registry.getVisibleTargets('common.save')
    expect(targets).toHaveLength(1)
    expect(targets[0]?.text).toContain('保存')
    scanner.destroy()
  })

  it('distinguishes identical visible text with different keys', () => {
    const dom = createDom('<main><button>保存' + encodeKeyMarker('common.save') + '</button><button>保存' + encodeKeyMarker('editor.save') + '</button></main>')
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.registry.getVisibleTargets('common.save')).toHaveLength(1)
    expect(scanner.registry.getVisibleTargets('editor.save')).toHaveLength(1)
    scanner.destroy()
  })

  it('deduplicates repeated uses of the same key across multiple nodes', () => {
    const marker = encodeKeyMarker('common.save')
    const dom = createDom('<main><button>保存' + marker + '</button><a>保存' + marker + '</a></main>')
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.registry.getVisibleTargets('common.save')).toHaveLength(2)
    expect(scanner.registry.getPendingKeys()).toEqual(['common.save'])
    scanner.destroy()
  })

  it('scans marker-bearing attributes and form values', () => {
    const dom = createDom('<main><input placeholder="名称' + encodeKeyMarker('form.name') + '"><input value="提交' + encodeKeyMarker('form.submit') + '"><img alt="用户' + encodeKeyMarker('user.avatar') + '"></main>')
    const input = dom.window.document.querySelectorAll('input')[1] as HTMLInputElement
    input.value = '提交' + encodeKeyMarker('form.submit')
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.registry.get('form.name')).toBeDefined()
    expect(scanner.registry.get('form.submit')).toBeDefined()
    expect(scanner.registry.get('user.avatar')).toBeDefined()
    scanner.destroy()
  })

  it('discovers markers added after startup', async () => {
    const dom = createDom('<main></main>')
    const scanner = createKeyScanner({ document: dom.window.document })
    const button = dom.window.document.createElement('button')
    button.textContent = '保存' + encodeKeyMarker('common.save')
    dom.window.document.querySelector('main')!.append(button)
    await new Promise(resolve => dom.window.setTimeout(resolve, 0))
    expect(scanner.registry.getVisibleTargets('common.save')).toHaveLength(1)
    scanner.destroy()
  })

  it('scans extended aria attributes, excludes inert subtrees, and cleans element bindings in O(1)', async () => {
    const dom = createDom(
      `<main>
        <input aria-placeholder="${encodeKeyMarker('field.hint')}" aria-description="${encodeKeyMarker('field.desc')}">
        <div role="slider" aria-valuetext="${encodeKeyMarker('slider.value')}"></div>
        <section inert><button>${encodeKeyMarker('inert.hidden')}</button></section>
      </main>`,
    )
    const scanner = createKeyScanner({ document: dom.window.document })
    expect(scanner.api.targets('field.hint')).toHaveLength(1)
    expect(scanner.api.targets('field.desc')).toHaveLength(1)
    expect(scanner.api.targets('slider.value')).toHaveLength(1)
    expect(scanner.api.targets('inert.hidden')).toEqual([])

    const input = dom.window.document.querySelector('input')!
    input.removeAttribute('aria-placeholder')
    await new Promise(resolve => dom.window.setTimeout(resolve, 0))
    expect(scanner.registry.get('field.hint')).toBeUndefined()
    expect(scanner.registry.get('field.desc')).toBeDefined()
    scanner.destroy()
  })
})
