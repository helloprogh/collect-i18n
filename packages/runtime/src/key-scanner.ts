import { RenderedMarkers } from './rendered-markers.js'
import { decodeKeyMarkers } from '@collect-i18n/marker'
import { isVisible, KeyRegistry, type KeyTargetSnapshot } from './key-registry.js'

const SKIPPED_SELECTOR = 'script,style,noscript,template'
// Never interpret routing, identifiers, event handlers or application data as UI.
const TEXT_ATTRIBUTES = new Set([
  'title',
  'placeholder',
  'alt',
  'aria-label',
  'aria-placeholder',
  'aria-description',
  'aria-valuetext',
  'aria-roledescription',
  'aria-braillelabel',
  'aria-brailleroledescription',
  'label',
])

export interface KeyRuntimeApi {
  targets(key?: string): KeyTargetSnapshot[]
  containsTextTarget?(root: Element, key: string, rect: NonNullable<KeyTargetSnapshot['rect']>): boolean
  getSnapshot(): KeyTargetSnapshot[]
  focus(target: string | { key?: string }): KeyTargetSnapshot | undefined
  waitForKey(key: string, timeoutMs?: number): Promise<KeyTargetSnapshot>
  waitForTarget(target: { key: string }, options?: { timeoutMs?: number; requireVisible?: boolean }): Promise<KeyTargetSnapshot>
  setTarget(target: { key: string } | null): void
  rescan(root?: ParentNode): void
  destroy(): void
}

export interface KeyScannerOptions { document?: Document }
export interface KeyScanner {
  readonly registry: KeyRegistry
  readonly api: KeyRuntimeApi
  scan(root?: ParentNode): void
  destroy(): void
}

function scanElement(registry: KeyRegistry, markers: RenderedMarkers, element: Element): void {
  if (element.closest(SKIPPED_SELECTOR)) return
  const tag = element.tagName.toUpperCase()
  const input = element as HTMLInputElement
  const button = tag === 'INPUT' && ['button', 'submit', 'reset'].includes(input.type)
  for (const attribute of element.attributes) {
    if (TEXT_ATTRIBUTES.has(attribute.name) || (button && attribute.name === 'value')) {
      for (const key of markers.read([attribute])) {
        registry.register({ key, element, source: 'attribute', attribute: attribute.name })
      }
    }
  }
  // Never rewrite editable form values or move the user's cursor.
  if (tag === 'TEXTAREA' || (tag === 'INPUT' && !button && !['hidden', 'password', 'checkbox', 'radio', 'file'].includes(input.type))) {
    for (const key of decodeKeyMarkers(input.value).keys) {
      registry.register({ key, element, source: 'value', attribute: 'value' })
    }
  }
  // The textarea text content is its defaultValue, not its displayed live value.
  if (tag === 'TEXTAREA' || tag === 'INPUT') return
  // Concatenate adjacent text nodes (a marker can straddle a splitText boundary),
  // but never associate descendant text with an ancestor host.
  let text: Node[] = []
  const flush = (): void => {
    if (!text.length) return
    for (const key of markers.read(text)) registry.register({ key, element, source: 'text' })
    text = []
  }
  for (const node of element.childNodes) {
    if (node.nodeType === 3) text.push(node)
    else flush()
  }
  flush()
}

export function createKeyScanner(options: KeyScannerOptions = {}): KeyScanner {
  const documentRef = options.document ?? globalThis.document
  if (!documentRef) throw new Error('Key scanner requires a browser Document')
  const Observer = documentRef.defaultView?.MutationObserver
  if (!Observer) throw new Error('Key scanner requires MutationObserver')
  const markers = new RenderedMarkers()
  const observer = new Observer(onMutations)
  // Flush before every read to invalidate same-value rewrites synchronously.
  const flushMutations = (): void => onMutations(observer.takeRecords())
  const registry = new KeyRegistry(flushMutations, binding => markers.has(binding))
  let destroyed = false
  const pending = new Set<() => void>()

  const scanTree = (root: ParentNode): void => {
    if (destroyed) return
    registry.pruneDisconnected()
    const visit = (element: Element): void => {
      registry.removeElement(element)
      if (element.isConnected) scanElement(registry, markers, element)
    }
    if (root.nodeType === 1) visit(root as Element)
    for (const element of root.querySelectorAll('*')) visit(element)
  }
  const scan = (root: ParentNode = documentRef): void => {
    flushMutations()
    scanTree(root)
  }
  const find = (key: string, requireVisible = true): KeyTargetSnapshot | undefined =>
    requireVisible ? registry.getVisibleTargets(key)[0] : registry.getSnapshot().find(target => target.key === key)

  const waitForTarget: KeyRuntimeApi['waitForTarget'] = (target, options = {}) => {
    if (destroyed) return Promise.reject(new Error('Key scanner has been destroyed'))
    const { timeoutMs = 60_000, requireVisible = true } = options
    scan()
    const current = find(target.key, requireVisible)
    if (current) return Promise.resolve(current)
    return new Promise((resolve, reject) => {
      const cleanup = (): void => { clearInterval(poll); clearTimeout(timer); pending.delete(cancel) }
      const cancel = (): void => { cleanup(); reject(new Error('Key scanner has been destroyed')) }
      // Layout/visibility and form value properties can change without a DOM
      // mutation (CSS transitions, input.value = ...), so observe via bounded polling.
      const poll = setInterval(() => {
        scan()
        const found = find(target.key, requireVisible)
        if (found) { cleanup(); resolve(found) }
      }, 50)
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`Timed out waiting for i18n key: ${target.key}`))
      }, timeoutMs)
      pending.add(cancel)
    })
  }

  function onMutations(records: MutationRecord[]): void {
    if (!records.length || destroyed) return
    const roots = new Set<Element>()
    for (const record of records) {
      if (markers.consume(record)) continue
      // Always rescan the host, including on removal of its last text child.
      const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement
      if (element) roots.add(element)
    }
    registry.pruneDisconnected()
    for (const root of roots) {
      if ([...roots].some(other => other !== root && other.contains(root))) continue
      scanTree(root)
    }
  }
  observer.observe(documentRef, { subtree: true, childList: true, characterData: true, attributes: true })
  scan()
  const onInput = (event: Event): void => {
    if (event.target && (event.target as Node).nodeType === 1) scan(event.target as Element)
  }
  documentRef.addEventListener('input', onInput, true)
  documentRef.addEventListener('change', onInput, true)

  const api: KeyRuntimeApi = {
    targets: key => key === undefined ? registry.getAllVisibleTargets() : registry.getVisibleTargets(key),
    containsTextTarget(root, key, rect) {
      // Distinguish the overlay's own message from an obscured page label.
      const entry = registry.get(key)
      if (!entry) return false
      for (const { element, source } of entry.bindings) {
        if (source !== 'text' || !root.contains(element) || !isVisible(element)) continue
        const box = element.getBoundingClientRect()
        if (Math.abs(box.x - rect.x) <= 1 && Math.abs(box.y - rect.y) <= 1 &&
            Math.abs(box.width - rect.width) <= 1 && Math.abs(box.height - rect.height) <= 1) return true
      }
      return false
    },
    getSnapshot: () => registry.getSnapshot(),
    focus(target) {
      const key = typeof target === 'string' ? target : target.key ?? ''
      const binding = [...(registry.get(key)?.bindings ?? [])].find(item => isVisible(item.element))
      if (!binding) return undefined
      binding.element.scrollIntoView?.({ block: 'center', inline: 'nearest' })
      return find(key)
    },
    waitForKey: (key, timeoutMs) => waitForTarget({ key }, { timeoutMs }),
    waitForTarget,
    setTarget() {},
    rescan: scan,
    destroy() {
      if (destroyed) return
      destroyed = true
      observer.disconnect()
      documentRef.removeEventListener('input', onInput, true)
      documentRef.removeEventListener('change', onInput, true)
      for (const cancel of pending) cancel()
      registry.destroy()
      const targetWindow = documentRef.defaultView as (Window & { __COLLECT_I18N__?: KeyRuntimeApi }) | null
      if (targetWindow?.__COLLECT_I18N__ === api) delete targetWindow.__COLLECT_I18N__
    },
  }
  const targetWindow = documentRef.defaultView as (Window & { __COLLECT_I18N__?: KeyRuntimeApi }) | null
  if (targetWindow) targetWindow.__COLLECT_I18N__ = api
  return { registry, api, scan, destroy: api.destroy }
}
