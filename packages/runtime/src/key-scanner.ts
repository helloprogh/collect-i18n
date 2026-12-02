import { extractKeyMarkers, MARKER_ATTRIBUTE_NAMES } from '@collect-i18n/marker';
import { KeyRegistry } from './key-registry.js';
import type { KeyRegistryApi } from './key-types.js';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA']);
const ATTRIBUTE_NAMES = new Set<string>(MARKER_ATTRIBUTE_NAMES);

function addText(registry: KeyRegistryApi, node: Text): void {
  const parent = node.parentElement;
  if (!parent || SKIP_TAGS.has(parent.tagName)) return;
  const extracted = extractKeyMarkers(node.data);
  let segmentStart = 0;
  for (const marker of extracted.markers) {
    const text = node.data.slice(segmentStart, marker.start);
    if (!text.trim()) { segmentStart = marker.end; continue; }
    registry.register({
      key: marker.key,
      element: parent,
      source: 'text',
      marker,
      text,
      textNode: node,
      textStart: segmentStart,
      textEnd: marker.start,
    });
    segmentStart = marker.end;
  }
}


function scanElement(registry: KeyRegistryApi, element: Element): void {
  for (const name of ATTRIBUTE_NAMES) {
    const value = element.getAttribute(name);
    if (value === null) continue;
    const extracted = extractKeyMarkers(value);
    for (const marker of extracted.markers) {
      if (!extracted.cleanText.trim()) continue;
      registry.register({ key: marker.key, element, source: 'attribute', attribute: name, marker, text: extracted.cleanText });
    }
  }
  for (const child of element.childNodes) {
    if (child.nodeType === 3) addText(registry, child as Text);
    else if (child.nodeType === 1) scanElement(registry, child as Element);
  }
}

function scanNode(registry: KeyRegistryApi, node: Node): void {
  if (node.nodeType === 3) { addText(registry, node as Text); return; }
  if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
  if (node.nodeType === 1) {
    scanElement(registry, node as Element);
    return;
  }
  for (const child of node.childNodes) scanNode(registry, child);
}

export function scanKeyMarkers(root: ParentNode, registry: KeyRegistryApi): void {
  scanNode(registry, root as Node);
}

export interface KeyCollectorRuntime {
  registry: KeyRegistryApi;
  targets(key?: string): ReturnType<KeyRegistryApi['getAllVisibleTargets']>;
  getSnapshot(): ReturnType<KeyRegistryApi['getAllVisibleTargets']>;
  rescan(root?: ParentNode): void;
  markCaptured(key: string): void;
  destroy(): void;
}

export function installKeyCollectorRuntime(documentRef: Document = document): KeyCollectorRuntime {
  const registry = new KeyRegistry();
  const scan = (root: ParentNode = documentRef): void => scanKeyMarkers(root, registry);
  scan();
  const MutationObserverCtor = documentRef.defaultView?.MutationObserver;
  if (!MutationObserverCtor) throw new Error('MutationObserver is required for key collection');
  const observer = new MutationObserverCtor(records => {
    const roots = new Set<Node>();
    for (const record of records) {
      if (record.type === 'childList') {
        for (const removed of record.removedNodes) {
          if (removed.nodeType === 1) {
            const element = removed as Element;
            registry.removeElement(element);
            for (const descendant of element.querySelectorAll('*')) registry.removeElement(descendant);
          }
        }
        for (const added of record.addedNodes) if (added.nodeType === 1 || added.nodeType === 3) roots.add(added);
        if (record.target.nodeType === 1) { registry.removeElement(record.target as Element); roots.add(record.target); }
      } else if (record.type === 'characterData' && record.target.nodeType === 3) {
        const owner = (record.target as Text).parentElement;
        if (owner) { registry.removeElement(owner); roots.add(owner); }
      } else if (record.type === 'attributes' && record.target.nodeType === 1) {
        registry.removeElement(record.target as Element);
        roots.add(record.target);
      }
    }
    for (const root of roots) {
      if (root.nodeType === 3) addText(registry, root as Text);
      else scan(root as ParentNode);
    }
  });
  observer.observe(documentRef.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: [...ATTRIBUTE_NAMES],
  });
  const targets = (key?: string) => key ? registry.getVisibleTargets(key) : registry.getAllVisibleTargets();
  return {
    registry,
    targets,
    getSnapshot: () => registry.getAllVisibleTargets(),
    rescan: (root = documentRef) => scan(root),
    markCaptured: key => registry.markCaptured(key),
    destroy: () => { observer.disconnect(); registry.destroy(); },
  };
}

declare global {
  interface Window { __COLLECT_I18N__?: KeyCollectorRuntime; }
}
