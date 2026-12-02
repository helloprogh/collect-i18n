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
})
