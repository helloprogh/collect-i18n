import { decodeKeyMarkers } from '@collect-i18n/marker'

export interface KeyBinding {
  readonly key: string
  readonly element: Element
  readonly source: 'text' | 'attribute' | 'value'
  readonly attribute?: string
}

export interface KeyTargetSnapshot {
  key: string
  kind: 'marker'
  attribute?: string
  text: string
  visible: boolean
  rect?: { x: number; y: number; width: number; height: number }
}

export interface KeyEntry {
  readonly key: string
  readonly bindings: ReadonlySet<KeyBinding>
  readonly captured: boolean
}

export function isVisible(element: Element): boolean {
  if (!element.isConnected || element.closest('[hidden],[aria-hidden="true"],[inert]')) return false
  const view = element.ownerDocument.defaultView
  if (!view) return false
  const style = view.getComputedStyle(element)
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
  for (let current: Element | null = element; current; current = current.parentElement) {
    const ancestorStyle = view.getComputedStyle(current)
    if (ancestorStyle.display === 'none' || ancestorStyle.contentVisibility === 'hidden'
      || (ancestorStyle.opacity !== '' && Number(ancestorStyle.opacity) === 0)) return false
  }
  return [...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)
}

function valueFor(binding: KeyBinding): string {
  if (binding.source === 'attribute' && binding.attribute) {
    return binding.element.getAttribute(binding.attribute) ?? ''
  }
  if (binding.source === 'value' && 'value' in binding.element) {
    return String((binding.element as HTMLInputElement).value ?? '')
  }
  // A descendant's marker cannot keep an obsolete ancestor binding alive.
  return [...binding.element.childNodes].map(node => node.nodeType === 3 ? node.nodeValue ?? '' : '\u0000').join('')
}

function textFor(binding: KeyBinding): string {
  return decodeKeyMarkers(valueFor(binding)).text.replaceAll('\u0000', '')
}

// Prefer rendered text (including an open tooltip) over the trigger's
// title, and title over an accessible name on the same control.
function capturePriority(binding: KeyBinding): number {
  if (binding.source !== 'attribute') return 0
  return binding.attribute === 'title' ? 1 : 2
}

function snapshot(binding: KeyBinding): KeyTargetSnapshot {
  const rect = binding.element.getBoundingClientRect()
  return {
    key: binding.key,
    kind: 'marker',
    ...(binding.source === 'attribute' ? { attribute: binding.attribute } : {}),
    text: textFor(binding),
    visible: isVisible(binding.element),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  }
}

export class KeyRegistry {
  readonly #bindings = new Map<string, Set<KeyBinding>>()
  readonly #byElement = new WeakMap<Element, Set<KeyBinding>>()
  readonly #connectedElements = new Set<Element>()
  readonly #captured = new Set<string>()

  constructor(
    private readonly flushMutations?: () => void,
    private readonly hasOrigin?: (binding: KeyBinding) => boolean,
  ) {}

  readonly #isCurrent = (binding: KeyBinding): boolean =>
    binding.element.isConnected && !binding.element.closest('script,style,noscript,template')
      && (this.hasOrigin?.(binding) || decodeKeyMarkers(valueFor(binding)).keys.includes(binding.key))

  #currentBindings(bindings?: Set<KeyBinding>): KeyBinding[] {
    // Retain all candidates so the runner can skip offscreen elements.
    return [...(bindings ?? [])].filter(this.#isCurrent).sort((a, b) => capturePriority(a) - capturePriority(b))
  }

  register(binding: KeyBinding): void {
    let entries = this.#bindings.get(binding.key)
    if (!entries) this.#bindings.set(binding.key, entries = new Set())
    for (const current of entries) {
      if (current.element === binding.element && current.source === binding.source && current.attribute === binding.attribute) return
    }
    entries.add(binding)
    let elementEntries = this.#byElement.get(binding.element)
    if (!elementEntries) this.#byElement.set(binding.element, elementEntries = new Set())
    elementEntries.add(binding)
    this.#connectedElements.add(binding.element)
  }

  removeElement(element: Element): void {
    const elementEntries = this.#byElement.get(element)
    if (!elementEntries) return
    for (const binding of elementEntries) {
      const entries = this.#bindings.get(binding.key)
      if (!entries) continue
      entries.delete(binding)
      if (entries.size === 0) this.#bindings.delete(binding.key)
    }
    this.#byElement.delete(element)
    this.#connectedElements.delete(element)
  }

  pruneDisconnected(): void {
    for (const element of this.#connectedElements) {
      if (!element.isConnected) this.removeElement(element)
    }
  }

  get(key: string): KeyEntry | undefined {
    this.flushMutations?.()
    const bindings = new Set(this.#currentBindings(this.#bindings.get(key)))
    return bindings.size ? { key, bindings, captured: this.#captured.has(key) } : undefined
  }

  getVisibleTargets(key: string): KeyTargetSnapshot[] {
    this.flushMutations?.()
    return this.#currentBindings(this.#bindings.get(key)).map(snapshot).filter(target => target.visible)
  }

  getAllVisibleTargets(): KeyTargetSnapshot[] {
    return this.getSnapshot().filter(target => target.visible)
  }

  /** Bounded context sample. The runner checks the selected key separately. */
  sampleViewport(): Array<{ key: string; text: string }> {
    this.flushMutations?.()
    const result: Array<{ key: string; text: string }> = []
    let visited = 0
    for (const bindings of this.#bindings.values()) {
      for (const binding of bindings) {
        if (++visited > 96 || result.length >= 12) return result
        const view = binding.element.ownerDocument.defaultView
        const rect = binding.element.getBoundingClientRect()
        if (!view || rect.right <= 0 || rect.bottom <= 0 || rect.left >= view.innerWidth || rect.top >= view.innerHeight) continue
        if (!this.#isCurrent(binding) || !isVisible(binding.element)) continue
        result.push({ key: binding.key, text: textFor(binding) })
        break
      }
    }
    return result
  }

  getSnapshot(): KeyTargetSnapshot[] {
    this.flushMutations?.()
    return [...this.#bindings.values()].flatMap(bindings => this.#currentBindings(bindings).map(snapshot))
  }

  getPendingKeys(): string[] {
    this.flushMutations?.()
    return [...this.#bindings.keys()].filter(key => !this.#captured.has(key))
  }

  markCaptured(key: string): void {
    this.#captured.add(key)
  }

  isCaptured(key: string): boolean {
    return this.#captured.has(key)
  }

  destroy(): void {
    this.#bindings.clear()
    this.#connectedElements.clear()
    this.#captured.clear()
  }
}
