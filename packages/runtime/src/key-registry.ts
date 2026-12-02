import type { KeyBinding, KeyEntry, KeyRegistryApi, KeyTargetSnapshot } from './key-types.js';

function visibleTarget(binding: KeyBinding): KeyTargetSnapshot | undefined {
  const { element } = binding;
  if (!element.isConnected) return undefined;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) return undefined;
  if (element.closest('[hidden],[inert],[aria-hidden="true"]')) return undefined;

  let rect: DOMRect | undefined;
  if (binding.textNode?.isConnected && binding.textStart !== undefined && binding.textEnd !== undefined) {
    try {
      const range = element.ownerDocument.createRange();
      range.setStart(binding.textNode, binding.textStart);
      range.setEnd(binding.textNode, binding.textEnd);
      const rangeRect = range.getBoundingClientRect();
      if (rangeRect.width > 0 && rangeRect.height > 0) rect = rangeRect;
    } catch { /* Fall back to the host element rectangle. */ }
  }
  rect ??= element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  return {
    key: binding.key,
    source: binding.source,
    attribute: binding.attribute,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    text: binding.text,
    route: element.ownerDocument.defaultView?.location.href ?? '',
    visible: true,
  };
}


export class KeyRegistry implements KeyRegistryApi {
  readonly #entries = new Map<string, KeyEntry>();
  readonly #bindingsByElement = new WeakMap<Element, Set<string>>();

  register(binding: KeyBinding): void {
    let entry = this.#entries.get(binding.key);
    if (!entry) {
      entry = { key: binding.key, bindings: new Set(), status: 'pending' };
      this.#entries.set(binding.key, entry);
    }
    const duplicate = [...entry.bindings].some(item =>
      item.element === binding.element && item.source === binding.source && item.attribute === binding.attribute);
    if (!duplicate) entry.bindings.add(binding);
    const keys = this.#bindingsByElement.get(binding.element) ?? new Set<string>();
    keys.add(binding.key);
    this.#bindingsByElement.set(binding.element, keys);
  }

  removeElement(element: Element): void {
    const keys = this.#bindingsByElement.get(element);
    if (!keys) return;
    for (const key of keys) {
      const entry = this.#entries.get(key);
      if (!entry) continue;
      for (const binding of entry.bindings) if (binding.element === element) entry.bindings.delete(binding);
      if (entry.bindings.size === 0 && entry.status === 'pending') this.#entries.delete(key);
    }
    this.#bindingsByElement.delete(element);
  }

  get(key: string): KeyEntry | undefined { return this.#entries.get(key); }

  getVisibleTargets(key: string): KeyTargetSnapshot[] {
    const entry = this.#entries.get(key);
    if (!entry || entry.status === 'captured') return [];
    return [...entry.bindings].map(visibleTarget).filter((item): item is KeyTargetSnapshot => Boolean(item));
  }

  getAllVisibleTargets(): KeyTargetSnapshot[] {
    return [...this.#entries.keys()].flatMap(key => this.getVisibleTargets(key));
  }

  getPendingKeys(): string[] {
    return [...this.#entries.values()].filter(entry => entry.status === 'pending').map(entry => entry.key);
  }

  markCaptured(key: string): void {
    const entry = this.#entries.get(key);
    if (entry && entry.status !== 'captured') {
      entry.status = 'captured';
      entry.capturedAt = Date.now();
    }
  }

  snapshot(): Array<{ key: string; status: 'pending' | 'captured'; bindingCount: number }> {
    return [...this.#entries.values()].map(entry => ({
      key: entry.key, status: entry.status, bindingCount: entry.bindings.size,
    }));
  }

  destroy(): void { this.#entries.clear(); }
}
