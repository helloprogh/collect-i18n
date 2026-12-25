import { afterEach, describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { appendKeyMarker, encodeKeyMarker } from '@collect-i18n/marker'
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
  // jsdom has no layout. The headless MessageBox test covers real geometry.
  Object.defineProperty(dom.window.Range.prototype, 'getClientRects', {
    value(this: Range) { return this.startContainer.parentElement!.getClientRects() },
  })
  doms.push(dom)
  return dom
}

describe('Key DOM scanner', () => {
  it('reads bounded HTML siblings without borrowing adjacent text or exposing markers', () => {
    const first = appendKeyMarker('删除<strong>甲&amp;乙</strong>吗？', 'dialog.body')
    const second = appendKeyMarker('可在<em>回收站</em>恢复。', 'dialog.note')
    const dom = createDom('<main>前缀' + first + '分隔' + second + '后缀</main>')
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    expect(document.querySelector('main')!.innerHTML).toBe('前缀删除<strong>甲&amp;乙</strong>吗？分隔可在<em>回收站</em>恢复。后缀')
    const expected = [{ key: 'dialog.body', text: '删除甲&乙吗？' }, { key: 'dialog.note', text: '可在回收站恢复。' }]
    expect(scanner.api.targets()).toMatchObject(expected)
    scanner.scan()
    expect(scanner.registry.sampleViewport()).toEqual(expected)
    scanner.destroy()
  })

  it('recognizes a nested translated parameter on the very first scan even across split text', () => {
    const item = appendKeyMarker('季度报表', 'item')
    const dialog = appendKeyMarker('<p>归档<strong>' + item + '</strong>吗？</p>', 'body')
    const { document } = createDom('<main>' + dialog + '</main>').window
    const text = document.querySelector('strong')!.firstChild as Text
    text.splitText(8)
    const scanner = createKeyScanner({ document })
    expect(scanner.api.targets('body')).toMatchObject([{ text: '归档季度报表吗？' }])
    expect(scanner.api.targets('item')).toMatchObject([{ text: '季度报表' }])
    expect(document.querySelector('main')!.textContent).toBe('归档季度报表吗？')
    scanner.destroy()
  })

  it('only measures rendered text, including a hidden fragment made visible later', () => {
    const html = '<span hidden>正文</span><script>代码</script><style>样式</style><template>模板</template><i style="opacity:0">不可见</i>'
    const dom = createDom('<main>标题' + appendKeyMarker(html, 'body') + '取消</main>')
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    expect(scanner.api.targets()).toEqual([])
    expect(scanner.registry.sampleViewport()).toEqual([])
    document.querySelector('span')!.hidden = false
    expect(scanner.api.targets()).toMatchObject([{ key: 'body', text: '正文' }])
    scanner.destroy()
  })

  it('invalidates replaced and rewritten descendants until fresh HTML is rendered', () => {
    const dom = createDom('<main></main>')
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    const host = document.querySelector('main')!
    const render = () => { host.innerHTML = appendKeyMarker('<strong>相同的内容</strong>', 'body') }
    render()
    expect(scanner.api.targets('body')).toHaveLength(1)
    host.querySelector('strong')!.textContent = '相同的内容'
    expect(scanner.api.targets('body')).toEqual([])
    scanner.scan()
    expect(scanner.api.targets('body')).toEqual([])
    expect(scanner.registry.getPendingKeys()).toEqual([])
    render()
    expect(scanner.api.targets('body')).toHaveLength(1)
    host.querySelector('strong')!.firstChild!.nodeValue = '相同的内容'
    scanner.scan()
    expect(scanner.api.targets('body')).toEqual([])
    expect(scanner.registry.getPendingKeys()).toEqual([])
    render()
    expect(scanner.api.targets('body')).toHaveLength(1)
    host.innerHTML = host.innerHTML
    expect(scanner.api.targets('body')).toEqual([])
    scanner.destroy()
  })

  it('keeps HTML rendered literally safe and rejects unmatched marker ends', () => {
    const dom = createDom('<main></main><aside></aside>')
    const { document } = dom.window
    const html = '<b>文案</b>'
    const marked = appendKeyMarker(html, 'body')
    document.querySelector('main')!.textContent = marked
    document.querySelector('aside')!.innerHTML = marked.slice(marked.indexOf('<'))
    const scanner = createKeyScanner({ document })
    expect(scanner.api.targets()).toMatchObject([{ key: 'body', text: html }])
    expect(document.querySelector('main b')).toBeNull()
    expect(document.querySelector('aside')!.innerHTML).toBe(html)
    scanner.destroy()
  })

  it('identifies a live title and invalidates a same-value rewrite without a new marker', () => {
    const dom = createDom(`<button title="查看详情${encodeKeyMarker('detail.tip')}">?</button>`)
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    const button = document.querySelector('button')!
    expect(button.title).toBe('查看详情')
    expect(scanner.api.targets('detail.tip')).toMatchObject([
      { attribute: 'title', text: '查看详情', visible: true },
    ])
    scanner.scan()
    expect(scanner.api.getSnapshot()[0]).toMatchObject({ key: 'detail.tip', attribute: 'title' })
    button.title = '查看详情'
    expect(scanner.api.targets('detail.tip')).toEqual([])
    scanner.destroy()
  })

  it('prefers rendered tooltip text over title, then title over aria-label while keeping all candidates', async () => {
    const marker = encodeKeyMarker('detail.tip')
    const dom = createDom(`<button aria-label="查看详情${marker}" title="查看详情${marker}">?</button>
      <div role="tooltip" hidden>查看详情${marker}</div>`)
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!
    expect(scanner.api.targets('detail.tip').map(target => target.attribute)).toEqual(['title', 'aria-label'])
    tooltip.hidden = false
    expect(scanner.api.targets().map(target => target.attribute)).toEqual([undefined, 'title', 'aria-label'])
    expect(await scanner.api.waitForKey('detail.tip')).not.toHaveProperty('attribute')
    tooltip.remove()
    expect(scanner.api.targets('detail.tip')[0]?.attribute).toBe('title')
    document.querySelector('button')!.removeAttribute('title')
    expect(scanner.api.targets('detail.tip')).toMatchObject([{ attribute: 'aria-label', text: '查看详情' }])
    scanner.destroy()
  })

  it('exposes only marked accessible text, leaving references and states untouched', () => {
    const names = [
      'aria-label', 'aria-description', 'aria-placeholder', 'aria-valuetext',
      'aria-roledescription', 'aria-braillelabel', 'aria-brailleroledescription',
    ]
    const attrs = names.map(name => `${name}="文案${encodeKeyMarker(name)}"`).join(' ')
    const ref = 'ref' + encodeKeyMarker('not.text')
    const dom = createDom(`<div ${attrs} aria-labelledby="${ref}" aria-describedby="${ref}" aria-expanded="false"></div>`)
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    const element = document.querySelector('div')!
    for (const name of names) {
      expect(element.getAttribute(name)).toBe('文案')
      expect(scanner.api.targets(name)).toMatchObject([{ attribute: name, text: '文案' }])
    }
    expect(scanner.api.targets('not.text')).toEqual([])
    expect(element.getAttribute('aria-labelledby')).toBe(ref)
    expect(element.getAttribute('aria-describedby')).toBe(ref)
    expect(element.getAttribute('aria-expanded')).toBe('false')
    scanner.destroy()
  })

  it('cleans accessible names and button captions without placing keys in the DOM', async () => {
    const dom = createDom(`<main>
      <button aria-label="创建${encodeKeyMarker('create.aria')}">添加${encodeKeyMarker('create.text')}</button>
      <input type="submit" value="确定${encodeKeyMarker('submit')}">
      <label id="name">姓名${encodeKeyMarker('name')}</label>
      <input aria-labelledby="name" placeholder="名称${encodeKeyMarker('hint')}">
      <img alt="头像${encodeKeyMarker('avatar')}">
    </main>`)
    const { document } = dom.window
    const scanner = createKeyScanner({ document })
    const button = document.querySelector('button')!
    expect(button.getAttribute('aria-label')).toBe('创建')
    expect(button.textContent).toBe('添加')
    expect(document.querySelector('input')!.value).toBe('确定')
    expect(scanner.api.targets('submit')[0]?.attribute).toBe('value')
    expect(scanner.api.targets('hint')[0]?.attribute).toBe('placeholder')
    expect(scanner.api.targets('avatar')[0]?.attribute).toBe('alt')
    expect(scanner.api.targets('create.text')[0]).not.toHaveProperty('attribute')
    expect(document.body.innerHTML).not.toMatch(/[\u2060-\u2064]|create\.aria|create\.text/)
    button.className = 'active'
    await Promise.resolve()
    scanner.scan()
    expect(scanner.api.targets().map(item => item.key).sort()).toEqual([
      'avatar', 'create.aria', 'create.text', 'hint', 'name', 'submit',
    ])
    scanner.destroy()
  })

  it('tracks newly rendered keys and invalidates same-value writes even before observers flush', async () => {
    const dom = createDom('<button></button>')
    const { document } = dom.window
    const button = document.querySelector('button')!
    const scanner = createKeyScanner({ document })
    button.textContent = '创建' + encodeKeyMarker('first')
    button.setAttribute('aria-label', '创建' + encodeKeyMarker('aria'))
    await Promise.resolve()
    expect(button.textContent).toBe('创建')
    expect(button.getAttribute('aria-label')).toBe('创建')
    expect(scanner.api.targets('first')).toHaveLength(1)
    expect(scanner.api.targets('aria')).toHaveLength(1)
    button.firstChild!.nodeValue = '创建' + encodeKeyMarker('second')
    button.setAttribute('aria-label', '创建')
    expect(scanner.api.targets('first')).toEqual([])
    expect(scanner.api.targets('aria')).toEqual([])
    expect(scanner.api.targets('second')).toHaveLength(1)
    expect(button.textContent).toBe('创建')
    button.firstChild!.nodeValue = '创建'
    expect(scanner.api.targets()).toEqual([])
    scanner.destroy()
  })

  it('preserves unrelated invisible characters, clones without keys and split node identity', () => {
    const dom = createDom('<button></button>')
    const { document } = dom.window
    const button = document.querySelector('button')!
    const first = document.createTextNode('甲' + encodeKeyMarker('a') + '乙')
    const second = document.createTextNode('丙' + encodeKeyMarker('b') + '\u2064\u2060\u2064')
    button.append(first, second)
    const middle = first.splitText(6)
    button.insertBefore(document.createTextNode(''), middle)
    const scanner = createKeyScanner({ document })
    expect(first.data).toBe('甲')
    expect(middle.data).toBe('乙')
    expect(second.data).toBe('丙\u2064\u2060\u2064')
    document.body.append(button.cloneNode(true))
    expect(scanner.api.targets('a')).toHaveLength(1)
    expect(scanner.api.targets('b')).toHaveLength(1)
    middle.remove()
    expect(scanner.api.targets('a')).toEqual([])
    expect(scanner.api.targets('b')).toHaveLength(1)
    scanner.destroy()
  })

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
    expect(scanner.api.targets('new')[0]).not.toHaveProperty('attribute')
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
