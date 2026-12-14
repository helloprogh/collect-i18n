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
function isCurrent(binding) {
  return binding.element.isConnected && !binding.element.closest("script,style,noscript,template") && decodeKeyMarkers(valueFor(binding)).keys.includes(binding.key);
}
function textFor(binding) {
  return decodeKeyMarkers(valueFor(binding)).text.replaceAll("\0", "");
}
function snapshot(binding) {
  const rect = binding.element.getBoundingClientRect();
  return {
    key: binding.key,
    kind: "marker",
    text: textFor(binding),
    visible: isVisible(binding.element),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  };
}
var KeyRegistry = class {
  #bindings = /* @__PURE__ */ new Map();
  #byElement = /* @__PURE__ */ new WeakMap();
  #connectedElements = /* @__PURE__ */ new Set();
  #captured = /* @__PURE__ */ new Set();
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
    const bindings = new Set([...this.#bindings.get(key) ?? []].filter(isCurrent));
    return bindings.size ? { key, bindings, captured: this.#captured.has(key) } : void 0;
  }
  getVisibleTargets(key) {
    return [...this.#bindings.get(key) ?? []].filter((binding) => isCurrent(binding) && isVisible(binding.element)).map(snapshot);
  }
  getAllVisibleTargets() {
    return [...this.#bindings.values()].flatMap(
      (bindings) => [...bindings].filter((binding) => isCurrent(binding) && isVisible(binding.element)).map(snapshot)
    );
  }
  getSnapshot() {
    return [...this.#bindings.values()].flatMap((bindings) => [...bindings].filter(isCurrent).map(snapshot));
  }
  getPendingKeys() {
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
  "label"
]);
function registerValue(registry, element, value, source, attribute) {
  for (const key of decodeKeyMarkers(value).keys) registry.register({ key, element, source, attribute });
}
function scanElement(registry, element) {
  if (element.closest(SKIPPED_SELECTOR)) return;
  for (const attribute of element.attributes) {
    if (TEXT_ATTRIBUTES.has(attribute.name)) {
      registerValue(registry, element, attribute.value, "attribute", attribute.name);
    }
  }
  const tag = element.tagName.toUpperCase();
  const input = element;
  if (tag === "TEXTAREA" || tag === "INPUT" && !["hidden", "password", "checkbox", "radio", "file"].includes(input.type)) {
    registerValue(registry, element, input.value, "value", "value");
  }
  if (tag === "TEXTAREA" || tag === "INPUT") return;
  let text = "";
  const flush = () => {
    if (text) registerValue(registry, element, text, "text");
    text = "";
  };
  for (const node of element.childNodes) {
    if (node.nodeType === 3) text += node.nodeValue ?? "";
    else flush();
  }
  flush();
}
function createKeyScanner(options = {}) {
  const documentRef = options.document ?? globalThis.document;
  if (!documentRef) throw new Error("Key scanner requires a browser Document");
  const Observer = documentRef.defaultView?.MutationObserver;
  if (!Observer) throw new Error("Key scanner requires MutationObserver");
  const registry = new KeyRegistry();
  let destroyed = false;
  const pending = /* @__PURE__ */ new Set();
  const scan = (root = documentRef) => {
    if (destroyed) return;
    registry.pruneDisconnected();
    const visit = (element) => {
      registry.removeElement(element);
      if (element.isConnected) scanElement(registry, element);
    };
    if (root.nodeType === 1) visit(root);
    for (const element of root.querySelectorAll("*")) visit(element);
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
  scan();
  const observer = new Observer((records) => {
    const roots = /* @__PURE__ */ new Set();
    for (const record of records) {
      const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (element) roots.add(element);
    }
    registry.pruneDisconnected();
    for (const root of roots) {
      if ([...roots].some((other) => other !== root && other.contains(root))) continue;
      scan(root);
    }
  });
  observer.observe(documentRef, { subtree: true, childList: true, characterData: true, attributes: true });
  const onInput = (event) => {
    if (event.target && event.target.nodeType === 1) scan(event.target);
  };
  documentRef.addEventListener("input", onInput, true);
  documentRef.addEventListener("change", onInput, true);
  const api = {
    targets: (key) => key === void 0 ? registry.getAllVisibleTargets() : registry.getVisibleTargets(key),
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
  const global = instance.global;
  if (current && releases.has(global)) return current;
  const composer = "postTranslation" in global ? {
    getPostTranslationHandler: () => global.postTranslation,
    setPostTranslationHandler: (handler) => {
      global.postTranslation = handler;
    }
  } : global;
  const release = installI18nKeyCapture(composer);
  try {
    if (!current) {
      const host = window;
      host.__COLLECT_I18N_KEYS__?.destroy();
      const scanner = createKeyScanner();
      const api = {
        registry: scanner.registry,
        rescan: scanner.scan,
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