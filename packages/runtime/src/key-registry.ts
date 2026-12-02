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
  evidenceGrade: 'A'
  evidenceProof: 'key-marker'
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
  if (!element.isConnected || element.closest('[hidden],[aria-hidden="true"]')) return false
  const view = element.ownerDocument.defaultView
  if (!view) return false
  const style = view.getComputedStyle(element)
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
  return [...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)
}

function textFor(binding: KeyBinding): string {
  if (binding.source === 'attribute' && binding.attribute) {
    return decodeKeyMarkers(binding.element.getAttribute(binding.attribute) ?? '').text
  }
  if (binding.source === 'value' && 'value' in binding.element) {
    return decodeKeyMarkers(String((binding.element as HTMLInputElement).value ?? '')).text
  }
  return decodeKeyMarkers(binding.element.textContent ?? '').text
}

function snapshot(binding: KeyBinding): KeyTargetSnapshot {
  const rect = binding.element.getBoundingClientRect()
  return {
    key: binding.key,
    kind: 'marker',
    evidenceGrade: 'A',
    evidenceProof: 'key-marker',
    text: textFor(binding),
    visible: isVisible(binding.element),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  }
}

export class KeyRegistry {
  readonly #bindings = new Map<string, Set<KeyBinding>>()
  readonly #captured = new Set<string>()

  register(binding: KeyBinding): void {
    let entries = this.#bindings.get(binding.key)
    if (!entries) this.#bindings.set(binding.key, entries = new Set())
    for (const current of entries) {
      if (current.element === binding.element && current.source === binding.source && current.attribute === binding.attribute) return
    }
    entries.add(binding)
  }

  removeElement(element: Element): void {
    for (const [key, bindings] of this.#bindings) {
      for (const binding of bindings) if (binding.element === element) bindings.delete(binding)
      if (bindings.size === 0) this.#bindings.delete(key)
    }
  }

  get(key: string): KeyEntry | undefined {
    const bindings = this.#bindings.get(key)
    return bindings ? { key, bindings, captured: this.#captured.has(key) } : undefined
  }

  getVisibleTargets(key: string): KeyTargetSnapshot[] {
    return [...(this.#bindings.get(key) ?? [])].filter(binding => isVisible(binding.element)).map(snapshot)
  }

  getAllVisibleTargets(): KeyTargetSnapshot[] {
    return [...this.#bindings.values()].flatMap(bindings =>
      [...bindings].filter(binding => isVisible(binding.element)).map(snapshot),
    )
  }

  getSnapshot(): KeyTargetSnapshot[] {
    return [...this.#bindings.values()].flatMap(bindings => [...bindings].map(snapshot))
  }

  getPendingKeys(): string[] {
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
    this.#captured.clear()
  }
}