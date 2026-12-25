// ../marker/dist/index.js
var MARKER_VERSION = 1;
var MARKER_BOUNDARY = "\u2064";
var MARKER_DIGITS = ["\u2060", "\u2061", "\u2062", "\u2063"];
var MAX_KEY_BYTES = 4096;
function checksum(bytes) {
  let value = 2166136261;
  for (const byte of bytes) {
    value ^= byte;
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value;
}
function byteToDigits(value) {
  return MARKER_DIGITS[value >>> 6 & 3] + MARKER_DIGITS[value >>> 4 & 3] + MARKER_DIGITS[value >>> 2 & 3] + MARKER_DIGITS[value & 3];
}
function uint32Bytes(value) {
  return [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];
}
function encodeKeyMarker(key) {
  if (typeof key !== "string" || !key) throw new TypeError("i18n key must be a non-empty string");
  if (key.length > MAX_KEY_BYTES) throw new RangeError("i18n key is too long");
  const keyBytes = new TextEncoder().encode(key);
  if (keyBytes.length > MAX_KEY_BYTES) throw new RangeError("i18n key is too long");
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(keyBytes) !== key) {
    throw new TypeError("i18n key must be a well-formed string");
  }
  const payload = [
    MARKER_VERSION,
    keyBytes.length >>> 8 & 255,
    keyBytes.length & 255,
    ...keyBytes
  ];
  const digest = checksum(Uint8Array.from(payload));
  payload.push(...uint32Bytes(digest));
  return MARKER_BOUNDARY + payload.map(byteToDigits).join("") + MARKER_BOUNDARY;
}
function appendKeyMarker(text, key) {
  return text + encodeKeyMarker(key);
}
var digitValues = new Map(MARKER_DIGITS.map((digit, index) => [digit, index]));
var markerPattern = /(?=\u2064([\u2060-\u2063]+)\u2064)/gu;
function decodeByte(digits) {
  if (digits.length !== 4) return void 0;
  let value = 0;
  for (const digit of digits) {
    const part = digitValues.get(digit);
    if (part === void 0) return void 0;
    value = value << 2 | part;
  }
  return value;
}
function checksum2(bytes) {
  let value = 2166136261;
  for (const byte of bytes) {
    value ^= byte;
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value;
}
function uint32(bytes) {
  return (bytes[0] << 24 >>> 0 | bytes[1] << 16 | bytes[2] << 8 | bytes[3]) >>> 0;
}
function decodePayload(encoded) {
  if (encoded.length % 4 !== 0 || encoded.length < 32 || encoded.length > (MAX_KEY_BYTES + 7) * 4) return void 0;
  const bytes = [];
  for (let index = 0; index < encoded.length; index += 4) {
    const byte = decodeByte(encoded.slice(index, index + 4));
    if (byte === void 0) return void 0;
    bytes.push(byte);
  }
  if (bytes[0] !== MARKER_VERSION) return void 0;
  const length = bytes[1] << 8 | bytes[2];
  if (length < 1 || length > MAX_KEY_BYTES || bytes.length !== 3 + length + 4) return void 0;
  const content = bytes.slice(0, 3 + length);
  const expected = uint32(bytes.slice(3 + length));
  if (checksum2(Uint8Array.from(content)) !== expected) return void 0;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes.slice(3, 3 + length)));
  } catch {
    return void 0;
  }
}
function decodeKeyMarkers(value) {
  const keys = [];
  let text = "";
  let cursor = 0;
  for (const match of value.matchAll(markerPattern)) {
    const index = match.index ?? 0;
    const key = decodePayload(match[1]);
    if (key === void 0) continue;
    text += value.slice(cursor, index);
    keys.push(key);
    cursor = index + match[1].length + 2;
  }
  text += value.slice(cursor);
  return { text, keys: [...new Set(keys)] };
}

// src/key-registry.ts
function isVisible(element) {
  if (!element.isConnected || element.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const style = view.getComputedStyle(element);
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  for (let current2 = element; current2; current2 = current2.parentElement) {
    const ancestorStyle = view.getComputedStyle(current2);
    if (ancestorStyle.display === "none" || ancestorStyle.contentVisibility === "hidden" || ancestorStyle.opacity !== "" && Number(ancestorStyle.opacity) === 0) return false;
  }
  return [...element.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0);
}
function valueFor(binding) {
  if (binding.source === "attribute" && binding.attribute) {
    return binding.element.getAttribute(binding.attribute) ?? "";
  }
  if (binding.source === "value" && "value" in binding.element) {
    return String(binding.element.value ?? "");
  }
  return [...binding.element.childNodes].map((node) => node.nodeType === 3 ? node.nodeValue ?? "" : "\0").join("");
}
function textFor(binding) {
  return decodeKeyMarkers(valueFor(binding)).text.replaceAll("\0", "");
}
function capturePriority(binding) {
  if (binding.source !== "attribute") return 0;
  return binding.attribute === "title" ? 1 : 2;
}
function snapshot(binding) {
  const rect = binding.element.getBoundingClientRect();
  return {
    key: binding.key,
    kind: "marker",
    ...binding.source === "attribute" ? { attribute: binding.attribute } : {},
    text: textFor(binding),
    visible: isVisible(binding.element),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  };
}
var KeyRegistry = class {
  constructor(flushMutations, hasOrigin) {
    this.flushMutations = flushMutations;
    this.hasOrigin = hasOrigin;
  }
  flushMutations;
  hasOrigin;
  #bindings = /* @__PURE__ */ new Map();
  #byElement = /* @__PURE__ */ new WeakMap();
  #connectedElements = /* @__PURE__ */ new Set();
  #captured = /* @__PURE__ */ new Set();
  #isCurrent = (binding) => binding.element.isConnected && !binding.element.closest("script,style,noscript,template") && (this.hasOrigin?.(binding) || decodeKeyMarkers(valueFor(binding)).keys.includes(binding.key));
  #currentBindings(bindings) {
    return [...bindings ?? []].filter(this.#isCurrent).sort((a, b) => capturePriority(a) - capturePriority(b));
  }
  register(binding) {
    let entries = this.#bindings.get(binding.key);
    if (!entries) this.#bindings.set(binding.key, entries = /* @__PURE__ */ new Set());
    for (const current2 of entries) {
      if (current2.element === binding.element && current2.source === binding.source && current2.attribute === binding.attribute) return;
    }
    entries.add(binding);
    let elementEntries = this.#byElement.get(binding.element);
    if (!elementEntries) this.#byElement.set(binding.element, elementEntries = /* @__PURE__ */ new Set());
    elementEntries.add(binding);
    this.#connectedElements.add(binding.element);
  }
  removeElement(element) {
    const elementEntries = this.#byElement.get(element);
    if (!elementEntries) return;
    for (const binding of elementEntries) {
      const entries = this.#bindings.get(binding.key);
      if (!entries) continue;
      entries.delete(binding);
      if (entries.size === 0) this.#bindings.delete(binding.key);
    }
    this.#byElement.delete(element);
    this.#connectedElements.delete(element);
  }
  pruneDisconnected() {
    for (const element of this.#connectedElements) {
      if (!element.isConnected) this.removeElement(element);
    }
  }
  get(key) {
    this.flushMutations?.();
    const bindings = new Set(this.#currentBindings(this.#bindings.get(key)));
    return bindings.size ? { key, bindings, captured: this.#captured.has(key) } : void 0;
  }
  getVisibleTargets(key) {
    this.flushMutations?.();
    return this.#currentBindings(this.#bindings.get(key)).map(snapshot).filter((target) => target.visible);
  }
  getAllVisibleTargets() {
    return this.getSnapshot().filter((target) => target.visible);
  }
  /** Bounded context sample. The runner checks the selected key separately. */
  sampleViewport() {
    this.flushMutations?.();
    const result = [];
    let visited = 0;
    for (const bindings of this.#bindings.values()) {
      for (const binding of bindings) {
        if (++visited > 96 || result.length >= 12) return result;
        const view = binding.element.ownerDocument.defaultView;
        const rect = binding.element.getBoundingClientRect();
        if (!view || rect.right <= 0 || rect.bottom <= 0 || rect.left >= view.innerWidth || rect.top >= view.innerHeight) continue;
        if (!this.#isCurrent(binding) || !isVisible(binding.element)) continue;
        result.push({ key: binding.key, text: textFor(binding) });
        break;
      }
    }
    return result;
  }
  getSnapshot() {
    this.flushMutations?.();
    return [...this.#bindings.values()].flatMap((bindings) => this.#currentBindings(bindings).map(snapshot));
  }
  getPendingKeys() {
    this.flushMutations?.();
    return [...this.#bindings.keys()].filter((key) => !this.#captured.has(key));
  }
  markCaptured(key) {
    this.#captured.add(key);
  }
  isCaptured(key) {
    return this.#captured.has(key);
  }
  destroy() {
    this.#bindings.clear();
    this.#connectedElements.clear();
    this.#captured.clear();
  }
};

// src/rendered-markers.ts
var RenderedMarkers = class {
  #origins = /* @__PURE__ */ new WeakMap();
  #clean = /* @__PURE__ */ new WeakMap();
  #writes = /* @__PURE__ */ new WeakSet();
  // Observe our own cleanup too. Ignore exactly its mutation, not an application
  // write of the same clean string immediately afterwards.
  consume(record) {
    const node = record.type === "characterData" ? record.target : record.type === "attributes" && record.attributeName ? record.target.getAttributeNode(record.attributeName) : null;
    if (!node) return false;
    if (this.#writes.delete(node)) return true;
    this.#origins.delete(node);
    this.#clean.delete(node);
    return false;
  }
  #remember(key, nodes) {
    const origin = { key, nodes };
    for (const node of nodes) {
      const entries = this.#origins.get(node) ?? [];
      entries.push(origin);
      this.#origins.set(node, entries);
    }
  }
  #write(node, clean) {
    this.#clean.set(node, clean);
    this.#writes.add(node);
    node.nodeValue = clean;
  }
  // Preserve Text node boundaries (Vue holds references to the individual
  // nodes). A marker may span several adjacent nodes after splitText().
  #cleanRun(nodes, raw, keys) {
    const spans = [];
    for (const key of keys) {
      const marker = encodeKeyMarker(key);
      for (let i = raw.indexOf(marker); i >= 0; i = raw.indexOf(marker, i + marker.length)) {
        spans.push({ start: i, end: i + marker.length, key });
      }
    }
    const values = nodes.map((node) => node.nodeValue ?? "");
    for (const { start, end, key } of spans.sort((a, b) => b.start - a.start)) {
      const parts = [];
      let offset = 0;
      nodes.forEach((node, i) => {
        const next = offset + (node.nodeValue?.length ?? 0);
        if (offset < end && next > start) {
          parts.push(node);
          const value = values[i];
          values[i] = value.slice(0, Math.max(0, start - offset)) + value.slice(end - offset);
        }
        offset = next;
      });
      this.#remember(key, parts);
    }
    nodes.forEach((node, i) => {
      if (node.nodeValue !== values[i]) this.#write(node, values[i]);
      else if (this.#origins.has(node)) this.#clean.set(node, values[i]);
    });
  }
  #current(origin) {
    return origin.nodes.every((node, index) => this.#origins.get(node)?.includes(origin) && this.#clean.get(node) === node.nodeValue && (index === 0 || node.previousSibling === origin.nodes[index - 1]));
  }
  has({ key, source, element, attribute }) {
    const matches = (node) => !!node && !!this.#origins.get(node)?.some((origin) => origin.key === key && this.#current(origin));
    if (source === "attribute" && attribute) return matches(element.getAttributeNode(attribute));
    return source === "text" && [...element.childNodes].some(matches);
  }
  read(nodes) {
    for (const node of nodes) {
      if (this.#origins.has(node) && this.#clean.get(node) !== node.nodeValue) {
        this.#origins.delete(node);
        this.#clean.delete(node);
      }
    }
    const raw = nodes.map((node) => node.nodeValue ?? "").join("");
    if (raw.includes(MARKER_BOUNDARY)) {
      const { keys: keys2, text } = decodeKeyMarkers(raw);
      if (keys2.length && nodes.length === 1) {
        for (const key of keys2) this.#remember(key, nodes);
        this.#write(nodes[0], text);
      } else if (keys2.length) {
        this.#cleanRun(nodes, raw, keys2);
      }
    }
    const keys = /* @__PURE__ */ new Set();
    for (const node of nodes) {
      for (const origin of this.#origins.get(node) ?? []) {
        if (this.#current(origin)) keys.add(origin.key);
      }
    }
    return keys;
  }
};

// src/key-scanner.ts
var SKIPPED_SELECTOR = "script,style,noscript,template";
var TEXT_ATTRIBUTES = /* @__PURE__ */ new Set([
  "title",
  "placeholder",
  "alt",
  "aria-label",
  "aria-placeholder",
  "aria-description",
  "aria-valuetext",
  "aria-roledescription",
  "aria-braillelabel",
  "aria-brailleroledescription",
  "label"
]);
function scanElement(registry, markers, element) {
  if (element.closest(SKIPPED_SELECTOR)) return;
  const tag = element.tagName.toUpperCase();
  const input = element;
  const button = tag === "INPUT" && ["button", "submit", "reset"].includes(input.type);
  for (const attribute of element.attributes) {
    if (TEXT_ATTRIBUTES.has(attribute.name) || button && attribute.name === "value") {
      for (const key of markers.read([attribute])) {
        registry.register({ key, element, source: "attribute", attribute: attribute.name });
      }
    }
  }
  if (tag === "TEXTAREA" || tag === "INPUT" && !button && !["hidden", "password", "checkbox", "radio", "file"].includes(input.type)) {
    for (const key of decodeKeyMarkers(input.value).keys) {
      registry.register({ key, element, source: "value", attribute: "value" });
    }
  }
  if (tag === "TEXTAREA" || tag === "INPUT") return;
  let text = [];
  const flush = () => {
    if (!text.length) return;
    for (const key of markers.read(text)) registry.register({ key, element, source: "text" });
    text = [];
  };
  for (const node of element.childNodes) {
    if (node.nodeType === 3) text.push(node);
    else flush();
  }
  flush();
}
function createKeyScanner(options = {}) {
  const documentRef = options.document ?? globalThis.document;
  if (!documentRef) throw new Error("Key scanner requires a browser Document");
  const Observer = documentRef.defaultView?.MutationObserver;
  if (!Observer) throw new Error("Key scanner requires MutationObserver");
  const markers = new RenderedMarkers();
  const observer = new Observer(onMutations);
  const flushMutations = () => onMutations(observer.takeRecords());
  const registry = new KeyRegistry(flushMutations, (binding) => markers.has(binding));
  let destroyed = false;
  const pending = /* @__PURE__ */ new Set();
  const scanTree = (root) => {
    if (destroyed) return;
    registry.pruneDisconnected();
    const visit = (element) => {
      registry.removeElement(element);
      if (element.isConnected) scanElement(registry, markers, element);
    };
    if (root.nodeType === 1) visit(root);
    for (const element of root.querySelectorAll("*")) visit(element);
  };
  const scan = (root = documentRef) => {
    flushMutations();
    scanTree(root);
  };
  const find = (key, requireVisible = true) => requireVisible ? registry.getVisibleTargets(key)[0] : registry.getSnapshot().find((target) => target.key === key);
  const waitForTarget = (target, options2 = {}) => {
    if (destroyed) return Promise.reject(new Error("Key scanner has been destroyed"));
    const { timeoutMs = 6e4, requireVisible = true } = options2;
    scan();
    const current2 = find(target.key, requireVisible);
    if (current2) return Promise.resolve(current2);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearInterval(poll);
        clearTimeout(timer);
        pending.delete(cancel);
      };
      const cancel = () => {
        cleanup();
        reject(new Error("Key scanner has been destroyed"));
      };
      const poll = setInterval(() => {
        scan();
        const found = find(target.key, requireVisible);
        if (found) {
          cleanup();
          resolve(found);
        }
      }, 50);
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for i18n key: ${target.key}`));
      }, timeoutMs);
      pending.add(cancel);
    });
  };
  function onMutations(records) {
    if (!records.length || destroyed) return;
    const roots = /* @__PURE__ */ new Set();
    for (const record of records) {
      if (markers.consume(record)) continue;
      const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (element) roots.add(element);
    }
    registry.pruneDisconnected();
    for (const root of roots) {
      if ([...roots].some((other) => other !== root && other.contains(root))) continue;
      scanTree(root);
    }
  }
  observer.observe(documentRef, { subtree: true, childList: true, characterData: true, attributes: true });
  scan();
  const onInput = (event) => {
    if (event.target && event.target.nodeType === 1) scan(event.target);
  };
  documentRef.addEventListener("input", onInput, true);
  documentRef.addEventListener("change", onInput, true);
  const api = {
    targets: (key) => key === void 0 ? registry.getAllVisibleTargets() : registry.getVisibleTargets(key),
    containsTextTarget(root, key, rect) {
      const entry = registry.get(key);
      if (!entry) return false;
      for (const { element, source } of entry.bindings) {
        if (source !== "text" || !root.contains(element) || !isVisible(element)) continue;
        const box = element.getBoundingClientRect();
        if (Math.abs(box.x - rect.x) <= 1 && Math.abs(box.y - rect.y) <= 1 && Math.abs(box.width - rect.width) <= 1 && Math.abs(box.height - rect.height) <= 1) return true;
      }
      return false;
    },
    getSnapshot: () => registry.getSnapshot(),
    focus(target) {
      const key = typeof target === "string" ? target : target.key ?? "";
      const binding = [...registry.get(key)?.bindings ?? []].find((item) => isVisible(item.element));
      if (!binding) return void 0;
      binding.element.scrollIntoView?.({ block: "center", inline: "nearest" });
      return find(key);
    },
    waitForKey: (key, timeoutMs) => waitForTarget({ key }, { timeoutMs }),
    waitForTarget,
    setTarget() {
    },
    rescan: scan,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      observer.disconnect();
      documentRef.removeEventListener("input", onInput, true);
      documentRef.removeEventListener("change", onInput, true);
      for (const cancel of pending) cancel();
      registry.destroy();
      const targetWindow2 = documentRef.defaultView;
      if (targetWindow2?.__COLLECT_I18N__ === api) delete targetWindow2.__COLLECT_I18N__;
    }
  };
  const targetWindow = documentRef.defaultView;
  if (targetWindow) targetWindow.__COLLECT_I18N__ = api;
  return { registry, api, scan, destroy: api.destroy };
}

// src/locale.ts
function isSimplifiedChinese(locale) {
  return /^zh(?:[-_]?hans)?(?:[-_]?cn)?$/i.test(locale);
}
function inspectLocale(global, selectChinese) {
  const host = global;
  const read = () => typeof host.locale === "string" ? host.locale : host.locale?.value;
  let active = read();
  if (typeof active !== "string") return;
  if (selectChinese && !(isSimplifiedChinese(active) && host.availableLocales?.includes(active))) {
    const choices = host.availableLocales?.filter(isSimplifiedChinese) ?? [];
    const preferred = choices.find((code) => /^zh[-_]cn$/i.test(code)) ?? choices[0];
    if (preferred) {
      try {
        if (typeof host.locale === "string") host.locale = preferred;
        else if (host.locale) host.locale.value = preferred;
      } catch {
      }
      active = read() ?? active;
    }
  }
  return { active, chinese: isSimplifiedChinese(active) };
}

// src/key-capture.ts
var installed = /* @__PURE__ */ new WeakMap();
function installI18nKeyCapture(composer) {
  const identity = composer;
  let installation = installed.get(identity);
  if (!installation) {
    const previous = composer.getPostTranslationHandler();
    const handler = (translated, key) => {
      const result = previous ? previous(translated, key) : translated;
      if (typeof result !== "string" || typeof key !== "string") return result;
      try {
        return appendKeyMarker(result, key);
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) return result;
        throw error;
      }
    };
    composer.setPostTranslationHandler(handler);
    installation = {
      references: 0,
      restore: () => {
        if (composer.getPostTranslationHandler() === handler) composer.setPostTranslationHandler(previous);
      }
    };
    installed.set(identity, installation);
  }
  const active = installation;
  active.references++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--active.references !== 0) return;
    active.restore();
    installed.delete(identity);
  };
}
function installKeyCapture(composer, documentRef = document) {
  const uninstallI18n = installI18nKeyCapture(composer);
  try {
    const scanner = createKeyScanner({ document: documentRef });
    return { scanner, uninstallI18n };
  } catch (error) {
    uninstallI18n();
    throw error;
  }
}
var current;
var releases = /* @__PURE__ */ new Map();
function attachI18nInstance(instance) {
  const global = instance?.global;
  if (!global || typeof global !== "object") {
    throw new Error("[collect-i18n] \u672A\u627E\u5230 Vue I18n \u5168\u5C40 Composer\uFF0C\u8BF7\u786E\u8BA4\u6A21\u5757\u5BFC\u51FA\u7684\u662F createI18n() \u8FD4\u56DE\u7684\u5B9E\u4F8B");
  }
  if (current && releases.has(global)) return current;
  const composer = "postTranslation" in global ? {
    getPostTranslationHandler: () => global.postTranslation,
    setPostTranslationHandler: (handler) => {
      global.postTranslation = handler;
    }
  } : global;
  if (typeof composer.getPostTranslationHandler !== "function" || typeof composer.setPostTranslationHandler !== "function") {
    throw new Error("[collect-i18n] \u5168\u5C40 Composer \u7F3A\u5C11 getPostTranslationHandler / setPostTranslationHandler \u6216 legacy postTranslation \u63A5\u53E3");
  }
  const release = installI18nKeyCapture(composer);
  try {
    if (window.__COLLECT_I18N_ZH_CN__) {
      inspectLocale(global, true);
    }
    if (!current) {
      const host = window;
      host.__COLLECT_I18N_KEYS__?.destroy();
      const scanner = createKeyScanner();
      const api = {
        registry: scanner.registry,
        rescan: scanner.scan,
        locales(selectChinese = false) {
          return Array.from(releases.keys(), (global2) => inspectLocale(global2, selectChinese)).filter((state) => state !== void 0);
        },
        destroy() {
          if (current !== api) return;
          scanner.destroy();
          for (const restore of releases.values()) restore();
          releases.clear();
          if (host.__COLLECT_I18N_KEYS__ === api) delete host.__COLLECT_I18N_KEYS__;
          current = void 0;
        }
      };
      host.__COLLECT_I18N_KEYS__ = current = api;
    }
    releases.set(global, release);
    return current;
  } catch (error) {
    release();
    throw error;
  }
}
export {
  KeyRegistry,
  attachI18nInstance,
  createKeyScanner,
  installI18nKeyCapture,
  installKeyCapture,
  isVisible
};
//# sourceMappingURL=index.js.map