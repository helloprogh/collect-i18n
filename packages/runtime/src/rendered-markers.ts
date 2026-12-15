import type { KeyBinding } from './key-registry.js'
import { decodeKeyMarkers, encodeKeyMarker, MARKER_BOUNDARY } from '@collect-i18n/marker'

// Provenance belongs to the particular DOM nodes that carried a valid marker,
// never to the translated string. Keep it out of HTML, ARIA and copied text.
interface Origin { key: string; nodes: Node[] }

export class RenderedMarkers {
  readonly #origins = new WeakMap<Node, Origin[]>()
  readonly #clean = new WeakMap<Node, string>()
  readonly #writes = new WeakSet<Node>()

  // Observe our own cleanup too. Ignore exactly its mutation, not an application
  // write of the same clean string immediately afterwards.
  consume(record: MutationRecord): boolean {
    const node = record.type === 'characterData' ? record.target
      : record.type === 'attributes' && record.attributeName
        ? (record.target as Element).getAttributeNode(record.attributeName) : null
    if (!node) return false
    if (this.#writes.delete(node)) return true
    this.#origins.delete(node)
    this.#clean.delete(node)
    return false
  }

  #remember(key: string, nodes: Node[]): void {
    const origin = { key, nodes }
    for (const node of nodes) {
      const entries = this.#origins.get(node) ?? []
      entries.push(origin)
      this.#origins.set(node, entries)
    }
  }

  #write(node: Node, clean: string): void {
    this.#clean.set(node, clean)
    this.#writes.add(node)
    node.nodeValue = clean
  }

  // Preserve Text node boundaries (Vue holds references to the individual
  // nodes). A marker may span several adjacent nodes after splitText().
  #cleanRun(nodes: Node[], raw: string, keys: string[]): void {
    const spans: { start: number; end: number; key: string }[] = []
    for (const key of keys) {
      const marker = encodeKeyMarker(key)
      for (let i = raw.indexOf(marker); i >= 0; i = raw.indexOf(marker, i + marker.length)) {
        spans.push({ start: i, end: i + marker.length, key })
      }
    }
    const values = nodes.map(node => node.nodeValue ?? '')
    for (const { start, end, key } of spans.sort((a, b) => b.start - a.start)) {
      const parts: Node[] = []
      let offset = 0
      nodes.forEach((node, i) => {
        const next = offset + (node.nodeValue?.length ?? 0)
        if (offset < end && next > start) {
          parts.push(node)
          const value = values[i]!
          values[i] = value.slice(0, Math.max(0, start - offset)) + value.slice(end - offset)
        }
        offset = next
      })
      this.#remember(key, parts)
    }
    nodes.forEach((node, i) => {
      if (node.nodeValue !== values[i]) this.#write(node, values[i]!)
      // An empty node can sit inside a split marker. Track it without
      // manufacturing a characterData mutation.
      else if (this.#origins.has(node)) this.#clean.set(node, values[i]!)
    })
  }

  #current(origin: Origin): boolean {
    return origin.nodes.every((node, index) =>
      this.#origins.get(node)?.includes(origin) && this.#clean.get(node) === node.nodeValue
      && (index === 0 || node.previousSibling === origin.nodes[index - 1]))
  }

  has({ key, source, element, attribute }: KeyBinding): boolean {
    const matches = (node: Node | null): boolean => !!node &&
      !!this.#origins.get(node)?.some(origin => origin.key === key && this.#current(origin))
    if (source === 'attribute' && attribute) return matches(element.getAttributeNode(attribute))
    return source === 'text' && [...element.childNodes].some(matches)
  }

  read(nodes: Node[]): Set<string> {
    // A detached subtree can change outside the document observer.
    for (const node of nodes) {
      if (this.#origins.has(node) && this.#clean.get(node) !== node.nodeValue) {
        this.#origins.delete(node)
        this.#clean.delete(node)
      }
    }
    const raw = nodes.map(node => node.nodeValue ?? '').join('')
    if (raw.includes(MARKER_BOUNDARY)) {
      const { keys, text } = decodeKeyMarkers(raw)
      if (keys.length && nodes.length === 1) {
        for (const key of keys) this.#remember(key, nodes)
        this.#write(nodes[0]!, text)
      } else if (keys.length) {
        this.#cleanRun(nodes, raw, keys)
      }
    }
    const keys = new Set<string>()
    for (const node of nodes) {
      for (const origin of this.#origins.get(node) ?? []) {
        if (this.#current(origin)) keys.add(origin.key)
      }
    }
    return keys
  }
}
