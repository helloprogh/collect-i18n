import type { RenderedFragment } from './rendered-markers.js'
import { decodeKeyMarkers } from '@collect-i18n/marker'

export interface KeyBinding {
  readonly key: string
  readonly element: Element
  readonly source: 'text' | 'attribute' | 'value'
  readonly attribute?: string
  readonly fragment?: RenderedFragment
}

export interface KeyTargetSnapshot {
  key: string
  kind: 'marker'
  /** Only requested by capture. Never written to the DOM. */
  markerId?: string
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

function allowsText(element: Element): boolean {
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
  return true
}

export function isVisible(element: Element): boolean {
  return allowsText(element) && [...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)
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

// Measure only visible text inside the marked fragment, excluding unrelated
// siblings and non-rendered markup. Never parse the translation as HTML here.
function fragmentSnapshot(key: string, fragment: RenderedFragment): KeyTargetSnapshot {
  let text = ''
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { node, start, end = node.length } of fragment.parts) {
    const parent = node.parentElement
    if (start >= end || !parent || parent.closest('script,style,noscript,template') || !allowsText(parent)) continue
    const range = node.ownerDocument.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    let rendered = false
    for (const box of range.getClientRects()) {
      if (box.width <= 0 || box.height <= 0) continue
      rendered = true
      left = Math.min(left, box.left)
      top = Math.min(top, box.top)
      right = Math.max(right, box.right)
      bottom = Math.max(bottom, box.bottom)
    }
    if (rendered) text += node.data.slice(start, end)
  }
  const visible = text.trim().length > 0
  return {
    key, kind: 'marker', text, visible,
    ...(visible ? { rect: { x: left, y: top, width: right - left, height: bottom - top } } : {}),
  }
}

export function snapshot(binding: KeyBinding): KeyTargetSnapshot {
  if (binding.fragment) return fragmentSnapshot(binding.key, binding.fragment)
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
  readonly #markerIds = new WeakMap<Node, string>()
  #nextId = 0
  readonly #byElement = new WeakMap<Element, Set<KeyBinding>>()
  readonly #connectedElements = new Set<Element>()
  readonly #captured = new Set<string>()

  constructor(
    private readonly flushMutations?: () => void,
    private readonly hasOrigin?: (binding: KeyBinding) => boolean,
  ) {}

  readonly #isCurrent = (binding: KeyBinding): boolean =>
    binding.element.isConnected && !binding.element.closest('script,style,noscript,template')
      && (this.hasOrigin?.(binding) || (!binding.fragment && decodeKeyMarkers(valueFor(binding)).keys.includes(binding.key)))

  #currentBindings(bindings?: Set<KeyBinding>): KeyBinding[] {
    // Retain all candidates so the runner can skip offscreen elements.
    return [...(bindings ?? [])].filter(this.#isCurrent).sort((a, b) => capturePriority(a) - capturePriority(b))
  }

  register(binding: KeyBinding): void {
    let entries = this.#bindings.get(binding.key)
    if (!entries) this.#bindings.set(binding.key, entries = new Set())
    for (const current of entries) {
      if (current.element === binding.element && current.source === binding.source && current.attribute === binding.attribute
        && current.fragment === binding.fragment) return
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

  getVisibleTargets(key: string, track = false): KeyTargetSnapshot[] {
    this.flushMutations?.()
    return this.#currentBindings(this.#bindings.get(key)).map(binding => {
      const target = snapshot(binding)
      if (track && target.visible) {
        // Rescanning creates new bindings. Follow the same connected node
        // across frames, never another instance with the same key and text.
        const node = binding.fragment?.parts[0]?.node ?? binding.element
        let id = this.#markerIds.get(node)
        if (!id) {
          id = `${performance.timeOrigin}:${++this.#nextId}`
          this.#markerIds.set(node, id)
        }
        target.markerId = id
      }
      return target
    }).filter(target => target.visible)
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
        if (!view || !this.#isCurrent(binding)) continue
        const fragment = binding.fragment ? fragmentSnapshot(binding.key, binding.fragment) : undefined
        const rect = fragment?.rect ?? binding.element.getBoundingClientRect()
        if (rect.x + rect.width <= 0 || rect.y + rect.height <= 0 || rect.x >= view.innerWidth || rect.y >= view.innerHeight) continue
        if (fragment ? !fragment.visible : !isVisible(binding.element)) continue
        result.push({ key: binding.key, text: fragment?.text ?? textFor(binding) })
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
    return [...this.#bindings.keys()].filter(key => !this.#captured.has(key)
      && [...this.#bindings.get(key)!].some(this.#isCurrent))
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
