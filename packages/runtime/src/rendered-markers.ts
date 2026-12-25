import type { KeyBinding } from './key-registry.js'
import { keyMarkerSpans, MARKER_BOUNDARY, type MarkerKind } from '@collect-i18n/marker'

// Provenance belongs to the particular DOM nodes that carried a valid marker,
// never to the translated string. Keep it out of HTML, ARIA and copied text.
interface Origin {
  key: string
  kind: MarkerKind
  nodes: Node[]
  offset: number
  fragment?: RenderedFragment
}

export interface RenderedFragment {
  parts: { node: Text; start: number; end?: number }[]
  current(): boolean
}

// A translated HTML string may be surrounded by unrelated siblings or even
// share its first/last text node with another translation. Walk only its span.
function textBetween(element: Element, first: Node, last: Node): Text[] {
  if (first.parentNode !== element || last.parentNode !== element) return []
  const walker = element.ownerDocument.createTreeWalker(element, 4 /* SHOW_TEXT */)
  walker.currentNode = first
  const nodes = [first as Text]
  while (walker.currentNode !== last) {
    const next = walker.nextNode()
    if (!next) return []
    nodes.push(next as Text)
  }
  return nodes
}

export class RenderedMarkers {
  readonly #origins = new WeakMap<Node, Origin[]>()
  readonly #clean = new WeakMap<Node, string>()
  readonly #writes = new WeakSet<Node>()
  readonly #revisions = new WeakMap<Node, { value: string }>()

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
    this.#revisions.delete(node)
    return false
  }

  #remember(origin: Origin): void {
    for (const node of origin.nodes) {
      const entries = this.#origins.get(node) ?? []
      entries.push(origin)
      this.#origins.set(node, entries)
    }
  }

  // Preserve Vue's Text node identities, including markers split across nodes.
  // Offsets refer to the clean text after removing all earlier markers.
  #cleanRun(nodes: Node[], raw: string): void {
    const values = nodes.map(node => node.nodeValue ?? '')
    for (const { start, end, key, kind } of keyMarkerSpans(raw)) {
      const origin: Origin = { key, kind, nodes: [], offset: 0 }
      let offset = 0
      nodes.forEach((node, i) => {
        const next = offset + (node.nodeValue?.length ?? 0)
        if (offset < end && next > start) {
          const value = values[i]!
          const removed = next - offset - value.length
          const from = Math.max(0, start - offset) - removed
          const to = Math.min(next, end) - offset - removed
          if (!origin.nodes.length) origin.offset = from
          origin.nodes.push(node)
          values[i] = value.slice(0, from) + value.slice(to)
        }
        offset = next
      })
      this.#remember(origin)
    }
    nodes.forEach((node, i) => {
      if (!this.#origins.has(node)) return
      const value = values[i]!
      this.#clean.set(node, value)
      // An outer HTML translation can contain an independently marked child.
      const revision = this.#revisions.get(node)
      if (revision) revision.value = value
      if (node.nodeValue === value) return
      this.#writes.add(node)
      node.nodeValue = value
    })
  }

  #current(origin: Origin): boolean {
    return origin.nodes.every((node, index) =>
      this.#origins.get(node)?.includes(origin) && this.#clean.get(node) === node.nodeValue
      && (index === 0 || node.previousSibling === origin.nodes[index - 1]))
  }

  has({ key, source, element, attribute, fragment }: KeyBinding): boolean {
    if (fragment) return fragment.current()
    const matches = (node: Node | null): boolean => !!node &&
      !!this.#origins.get(node)?.some(origin => origin.key === key && this.#current(origin)
        && (source === 'attribute' || origin.kind === 'text'))
    if (source === 'attribute' && attribute) return matches(element.getAttributeNode(attribute))
    return source === 'text' && [...element.childNodes].some(matches)
  }

  read(nodes: Node[]): Origin[] {
    // A detached subtree can change outside the document observer.
    for (const node of nodes) {
      if (this.#origins.has(node) && this.#clean.get(node) !== node.nodeValue) {
        this.#origins.delete(node)
        this.#clean.delete(node)
      }
    }
    const raw = nodes.map(node => node.nodeValue ?? '').join('')
    if (raw.includes(MARKER_BOUNDARY)) this.#cleanRun(nodes, raw)
    return nodes.flatMap(node => (this.#origins.get(node) ?? [])
      .filter(origin => node === origin.nodes[0] && this.#current(origin)))
  }

  #fragment(element: Element, start: Origin, end: Origin): RenderedFragment {
    const first = start.nodes[0]!
    const last = end.nodes[0]!
    // Unlike static innerHTML, a slot can update independently without Vue
    // rewriting either marker. Both cleared Text anchors must still be the
    // original siblings, in order. Read their live contents on every snapshot.
    if (start.kind === 'vnodeStart') {
      return {
        get parts() {
          return textBetween(element, first, last).slice(1, -1).map(node => ({ node, start: 0 }))
        },
        current: () => this.#current(start) && this.#current(end)
          && first.parentNode === element && last.parentNode === element
          && first.nodeValue === '' && last.nodeValue === ''
          && !!(first.compareDocumentPosition(last) & 4 /* DOCUMENT_POSITION_FOLLOWING */),
      }
    }
    const parts = textBetween(element, first, last).map(node => {
      const revision = this.#revisions.get(node) ?? { value: node.data }
      this.#revisions.set(node, revision)
      return { node, revision, start: node === first ? start.offset : 0, end: node === last ? end.offset : undefined }
    })
    return {
      parts,
      current: () => {
        if (!this.#current(start) || !this.#current(end)) return false
        const live = textBetween(element, first, last)
        return live.length === parts.length && parts.every(({ node, revision }, i) =>
          node === live[i] && node.data === revision.value && this.#revisions.get(node) === revision)
      },
    }
  }

  *textBindings(element: Element): Generator<KeyBinding> {
    const stack: Origin[] = []
    for (let child = element.firstChild; child;) {
      if (child.nodeType !== 3) { child = child.nextSibling; continue }
      const run: Node[] = []
      while (child?.nodeType === 3) {
        run.push(child)
        child = child.nextSibling
      }
      for (const origin of this.read(run)) {
        const { key, kind } = origin
        if (kind === 'text') {
          // Vue also allows a slot containing just {{ t('link') }}. Its own
          // Text node shares a parent with the sentence and other slots.
          if (stack.at(-1)?.kind === 'vnodeStart' && origin.offset > 0) {
            const node = origin.nodes[0]! as Text
            const fragment = {
              parts: [{ node, start: 0, end: origin.offset }],
              current: () => node.parentNode === element && this.#current(origin),
            }
            yield { key, element, source: 'text', fragment }
          } else yield { key, element, source: 'text' }
        } else if (kind === 'htmlStart' || kind === 'vnodeStart') stack.push(origin)
        else {
          const start = stack.pop()
          if (start?.key !== key || (start.kind === 'vnodeStart') !== (kind === 'vnodeEnd')) continue
          // Vue may reuse just one boundary when a plural branch changes
          // the child count. Static HTML must never rebind stale descendants.
          const fragment = kind === 'vnodeEnd' ? this.#fragment(element, start, origin)
            : (start.fragment ??= this.#fragment(element, start, origin))
          yield { key, element, source: 'text', fragment }
        }
      }
    }
  }
}
