import { decodeKeyMarkers } from '@collect-i18n/marker'
import { isVisible, KeyRegistry, type KeyTargetSnapshot } from './key-registry.js'

const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])
const VALUE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export interface KeyRuntimeApi {
  targets(key?: string): KeyTargetSnapshot[]
  getVisibleOccurrences(key?: string): KeyTargetSnapshot[]
  getSnapshot(): KeyTargetSnapshot[]
  focus(target: string | { key?: string }): KeyTargetSnapshot | undefined
  waitForKey(key: string, timeoutMs?: number): Promise<KeyTargetSnapshot>\n  waitForTarget(target: { key: string }, options?: { timeoutMs?: number; requireVisible?: boolean }): Promise<KeyTargetSnapshot>
  setTarget(target: { key: string } | null): void
  rescan(root?: ParentNode): void
  destroy(): void
}

export interface KeyScannerOptions {
  document?: Document
}

export interface KeyScanner {
  readonly registry: KeyRegistry
  readonly api: KeyRuntimeApi
  scan(root?: ParentNode): void
  destroy(): void
}

function registerValue(
  registry: KeyRegistry,
  element: Element,
  value: string,
  source: 'text' | 'attribute' | 'value',
  attribute?: string,
): void {
  for (const key of decodeKeyMarkers(value).keys) {
    registry.register({ key, element, source, attribute })
  }
}

function scanElement(registry: KeyRegistry, element: Element): void {
  if (SKIPPED_TAGS.has(element.tagName)) return

  for (const attribute of [...element.attributes]) {
    if (attribute.name === 'style' || attribute.name === 'class') continue
    registerValue(registry, element, attribute.value, 'attribute', attribute.name)
  }

  if (VALUE_TAGS.has(element.tagName)) {
    const value = (element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value
    registerValue(registry, element, value, 'value', 'value')
  }

  // Only direct text children are registered against this element. Descendant
  // text is associated with its own nearest host element when that element is
  // visited by the tree scan.
  for (const node of [...element.childNodes]) {
    if (node.nodeType !== 3) continue
    for (const key of decodeKeyMarkers(node.nodeValue ?? '').keys) {
      registry.register({ key, element, source: 'text' })
    }
  }
}

export function createKeyScanner(options: KeyScannerOptions = {}): KeyScanner {
  const documentRef = options.document ?? globalThis.document
  if (!documentRef) throw new Error('Key scanner requires a browser Document')

  const Observer = documentRef.defaultView?.MutationObserver
  if (!Observer) throw new Error('Key scanner requires MutationObserver')

  const registry = new KeyRegistry()
  let destroyed = false

  const scan = (root: ParentNode = documentRef): void => {
    if (destroyed) return
    if (root.nodeType === 1) {
      const element = root as Element
      registry.removeElement(element)
      scanElement(registry, element)
    }
    for (const element of root.querySelectorAll?.('*') ?? []) {
      registry.removeElement(element)
      scanElement(registry, element)
    }
  }

  const find = (key: string): KeyTargetSnapshot | undefined =>
    registry.getVisibleTargets(key).find(target =>
      target.rect && target.rect.width > 0 && target.rect.height > 0,
    )

  const waitForKey = (key: string, timeoutMs = 60_000): Promise<KeyTargetSnapshot> => {
    const current = find(key)
    if (current) return Promise.resolve(current)

    return new Promise((resolve, reject) => {
      const observer = new Observer(check)
      const timer = setTimeout(() => {
        observer.disconnect()
        reject(new Error(\`Timed out waiting for i18n key: \${key}\`))
      }, timeoutMs)

      function check(): void {
        const target = find(key)
        if (!target) return
        clearTimeout(timer)
        observer.disconnect()
        resolve(target)
      }

      observer.observe(documentRef.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      })
      check()
    })
  }

  scan(documentRef)
  const observer = new Observer(records => {
    const roots = new Set<Element>()

    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.removedNodes) {
          if (node.nodeType !== 1) continue
          const element = node as Element
          registry.removeElement(element)
          for (const child of element.querySelectorAll('*')) registry.removeElement(child)
        }
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) roots.add(node as Element)
          else if (node.parentElement) roots.add(node.parentElement)
        }
      } else {
        const element = record.target.nodeType === 1
          ? record.target as Element
          : record.target.parentElement
        if (element) roots.add(element)
      }
    }

    for (const root of roots) scan(root)
  })

  observer.observe(documentRef.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })

  const api: KeyRuntimeApi = {
    targets: key => key ? registry.getVisibleTargets(key) : registry.getAllVisibleTargets(),
    getVisibleOccurrences: key => key ? registry.getVisibleTargets(key) : registry.getAllVisibleTargets(),
    getSnapshot: () => registry.getSnapshot(),
    focus(target) {\n      const key = typeof target === 'string' ? target : target.key ?? '';
      const binding = [...(registry.get(key)?.bindings ?? [])]
        .find(item => isVisible(item.element))
      if (!binding) return undefined
      binding.element.scrollIntoView({ block: 'center', inline: 'nearest' })
      return find(key)
    },
    waitForKey,
    setTarget() {},
    rescan: scan,
    destroy() {
      if (destroyed) return
      destroyed = true
      observer.disconnect()
      registry.destroy()
      const targetWindow = documentRef.defaultView as (Window & { __COLLECT_I18N__?: KeyRuntimeApi }) | null
      if (targetWindow?.__COLLECT_I18N__ === api) delete targetWindow.__COLLECT_I18N__
    },
  }

  const targetWindow = documentRef.defaultView as (Window & { __COLLECT_I18N__?: KeyRuntimeApi }) | null
  if (targetWindow) targetWindow.__COLLECT_I18N__ = api

  return { registry, api, scan, destroy: api.destroy }
}
