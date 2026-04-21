// HTML cleaner core — pure, DOM-based, no dependencies.
// Runs in the browser via DOMParser; testable under jsdom.
//
// Public API:
//   cleanHtml(html: string, opts?: Options) -> { html, stats }

const log = {
  debug: (...a) => console.debug("[cleaner]", ...a),
  info:  (...a) => console.info("[cleaner]", ...a),
  warn:  (...a) => console.warn("[cleaner]", ...a),
};

export const DEFAULTS = {
  removeScripts: true,
  removeStyles: true,
  removeSvg: true,
  removeNoscript: true,
  removeIframe: false,
  removeHeadMeta: true,          // drops <link>, most <meta>; keeps <title> + <meta name="description">
  removeComments: true,
  removeClass: true,
  removeStyle: true,
  removeData: true,
  removeAria: true,              // keeps aria-label / aria-labelledby
  removeEvents: true,
  removeMediaJunk: true,         // srcset, sizes, loading, nonce, integrity, etc.
  removeFrameworkAttrs: true,    // js* (Closure), __* (dunder), interaction hints, empty-valued attrs
  removeEmpty: true,             // drops elements with no text/children/meaningful attrs
  unwrapCustomElements: true,    // treats <c-wiz>, <sl-button>, etc. like <div> wrappers
  collapseWrappers: true,
  collapseWhitespace: true,
  bodyOnly: false,
};

const MEDIA_JUNK_ATTRS = new Set([
  "srcset", "sizes", "loading", "decoding", "fetchpriority",
  "crossorigin", "referrerpolicy", "integrity", "nonce",
  "importance", "ping",
]);

const ARIA_KEEP = new Set(["aria-label", "aria-labelledby"]);

const KEEP_META_NAMES = new Set(["description"]);

// Interaction / UX hints that carry no structural meaning for an LLM.
const INTERACTION_HINT_ATTRS = new Set([
  "tabindex", "contenteditable", "draggable", "spellcheck",
  "autocomplete", "autocorrect", "autocapitalize",
]);

// HTML boolean attributes serialize with an empty string value. They must not
// be dropped by the "strip empty-valued attrs" rule.
const HTML_BOOLEAN_ATTRS = new Set([
  "allowfullscreen", "async", "autofocus", "autoplay", "checked",
  "controls", "default", "defer", "disabled", "formnovalidate",
  "hidden", "inert", "ismap", "itemscope", "loop", "multiple",
  "muted", "nomodule", "novalidate", "open", "playsinline",
  "readonly", "required", "reversed", "selected",
]);

// Void elements — kept even when they have no children (they can't have any).
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

// Attributes that, when present, keep an otherwise-empty element alive.
const KEEP_EMPTY_WITH_ATTRS = new Set([
  "aria-label", "aria-labelledby", "alt", "title", "role",
  "href", "src", "name", "id", "for",
]);

// Tags that are structural roots and must never be removed.
const NEVER_REMOVE = new Set(["html", "head", "body"]);

// Wrappers that are safe to unwrap when they have no meaningful attributes
// and contain exactly one element child.
const WRAPPER_TAGS = new Set(["div", "span", "section"]);


export function cleanHtml(html, userOpts = {}) {
  const opts = { ...DEFAULTS, ...userOpts };
  const stats = {
    inputBytes: byteLength(html),
    outputBytes: 0,
    removed: {
      scripts: 0, styles: 0, svgs: 0, noscript: 0, iframes: 0,
      links: 0, metas: 0, comments: 0,
      classAttrs: 0, styleAttrs: 0, dataAttrs: 0, ariaAttrs: 0,
      eventAttrs: 0, mediaJunkAttrs: 0, frameworkAttrs: 0,
      wrappersUnwrapped: 0, emptyElements: 0,
    },
  };

  log.info("cleaning", { bytes: stats.inputBytes, opts });

  const doc = new DOMParser().parseFromString(html, "text/html");

  if (opts.removeComments) removeComments(doc, stats);
  dropElementsByTag(doc, opts, stats);
  if (opts.removeHeadMeta) trimHeadMeta(doc, stats);
  stripAttributes(doc, opts, stats);

  // Wrapper-collapse and empty-removal feed each other: unwrapping exposes new
  // empty elements; removing empties exposes new unwrappable parents. Iterate
  // until nothing changes (capped for safety).
  for (let pass = 0; pass < 8; pass++) {
    const before = stats.removed.wrappersUnwrapped + stats.removed.emptyElements;
    if (opts.collapseWrappers) collapseWrappersOnePass(doc, opts, stats);
    if (opts.removeEmpty) removeEmptyElementsOnePass(doc, stats);
    if (stats.removed.wrappersUnwrapped + stats.removed.emptyElements === before) break;
  }

  let out = serialize(doc, opts);
  if (opts.collapseWhitespace) out = collapseWhitespace(out);

  stats.outputBytes = byteLength(out);
  log.info("done", {
    output: stats.outputBytes,
    reduction: pct(1 - stats.outputBytes / Math.max(stats.inputBytes, 1)),
    removed: stats.removed,
  });

  return { html: out, stats };
}


// --- element-level passes ------------------------------------------------

function removeComments(doc, stats) {
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  for (const c of nodes) c.remove();
  stats.removed.comments += nodes.length;
  log.debug("removed comments", nodes.length);
}

function dropElementsByTag(doc, opts, stats) {
  const tagMap = [
    ["script",   opts.removeScripts,  "scripts"],
    ["style",    opts.removeStyles,   "styles"],
    ["svg",      opts.removeSvg,      "svgs"],
    ["noscript", opts.removeNoscript, "noscript"],
    ["iframe",   opts.removeIframe,   "iframes"],
  ];
  for (const [tag, enabled, statKey] of tagMap) {
    if (!enabled) continue;
    const els = doc.querySelectorAll(tag);
    for (const el of els) el.remove();
    stats.removed[statKey] += els.length;
    if (els.length) log.debug(`removed <${tag}>`, els.length);
  }
}

function trimHeadMeta(doc, stats) {
  const head = doc.head;
  if (!head) return;

  for (const link of [...head.querySelectorAll("link")]) {
    link.remove();
    stats.removed.links++;
  }
  for (const meta of [...head.querySelectorAll("meta")]) {
    const name = (meta.getAttribute("name") || "").toLowerCase();
    if (KEEP_META_NAMES.has(name)) continue;
    meta.remove();
    stats.removed.metas++;
  }
  for (const base of [...head.querySelectorAll("base")]) base.remove();
  log.debug("trimmed head", { links: stats.removed.links, metas: stats.removed.metas });
}


// --- attribute pass ------------------------------------------------------

function stripAttributes(doc, opts, stats) {
  const all = doc.querySelectorAll("*");
  for (const el of all) {
    // Snapshot because we mutate while iterating.
    const attrs = [...el.attributes];
    for (const { name } of attrs) {
      const lower = name.toLowerCase();

      if (opts.removeEvents && lower.startsWith("on")) {
        el.removeAttribute(name);
        stats.removed.eventAttrs++;
        continue;
      }
      if (opts.removeClass && lower === "class") {
        el.removeAttribute(name);
        stats.removed.classAttrs++;
        continue;
      }
      if (opts.removeStyle && lower === "style") {
        el.removeAttribute(name);
        stats.removed.styleAttrs++;
        continue;
      }
      if (opts.removeData && lower.startsWith("data-")) {
        el.removeAttribute(name);
        stats.removed.dataAttrs++;
        continue;
      }
      if (opts.removeAria && lower.startsWith("aria-") && !ARIA_KEEP.has(lower)) {
        el.removeAttribute(name);
        stats.removed.ariaAttrs++;
        continue;
      }
      if (opts.removeMediaJunk && MEDIA_JUNK_ATTRS.has(lower)) {
        el.removeAttribute(name);
        stats.removed.mediaJunkAttrs++;
        continue;
      }
      if (opts.removeFrameworkAttrs && isFrameworkAttr(lower, el.getAttribute(name))) {
        el.removeAttribute(name);
        stats.removed.frameworkAttrs++;
      }
    }
  }
  log.debug("stripped attrs", stats.removed);
}

function isFrameworkAttr(name, value) {
  // Google Closure / c-wiz runtime hooks.
  if (/^js[a-z]/.test(name)) return true;
  // Double-underscore framework internals (e.g. __is_owner, __next_hydrate_ctx).
  if (name.startsWith("__")) return true;
  // Interaction-only hints.
  if (INTERACTION_HINT_ATTRS.has(name)) return true;
  // Boolean-style junk: empty value on a non-boolean attribute (e.g. jsshadow="",
  // c-wiz="", componentkey=""). Keep real HTML boolean attrs.
  if (value === "" && !HTML_BOOLEAN_ATTRS.has(name)) return true;
  return false;
}


// --- wrapper collapse + empty removal ------------------------------------

// Unwrap <div>/<span>/<section> (and, if enabled, any custom element) with no
// remaining attributes whose contents are a single element child. One pass;
// the caller loops until stable.
function collapseWrappersOnePass(doc, opts, stats) {
  const els = doc.querySelectorAll("*");
  for (const el of els) {
    if (!isUnwrappable(el, opts)) continue;
    unwrap(el);
    stats.removed.wrappersUnwrapped++;
  }
}

function isUnwrappable(el, opts) {
  const tag = el.tagName.toLowerCase();
  const isWrapper = WRAPPER_TAGS.has(tag);
  const isCustom = opts.unwrapCustomElements && tag.includes("-");
  if (!isWrapper && !isCustom) return false;
  if (NEVER_REMOVE.has(tag)) return false;
  if (el.attributes.length > 0) return false;         // any surviving attr = meaningful

  const children = [...el.childNodes].filter(n => !isBlankText(n));
  if (children.length !== 1) return false;
  return children[0].nodeType === 1;                  // ELEMENT_NODE
}

// Remove elements that carry no content and no meaningful attributes. One
// pass; caller loops until stable.
function removeEmptyElementsOnePass(doc, stats) {
  // Walk bottom-up so children are evaluated before parents.
  const all = [...doc.querySelectorAll("*")].reverse();
  for (const el of all) {
    if (isRemovableEmpty(el)) {
      el.remove();
      stats.removed.emptyElements++;
    }
  }
}

function isRemovableEmpty(el) {
  const tag = el.tagName.toLowerCase();
  if (NEVER_REMOVE.has(tag)) return false;
  if (VOID_TAGS.has(tag)) return false;
  if (elementHasContent(el)) return false;
  for (const attr of el.attributes) {
    if (KEEP_EMPTY_WITH_ATTRS.has(attr.name.toLowerCase())) return false;
  }
  return true;
}

function elementHasContent(el) {
  for (const node of el.childNodes) {
    if (node.nodeType === 1) return true;             // element child
    if (node.nodeType === 3 && node.nodeValue.trim()) return true;
  }
  return false;
}

function isBlankText(node) {
  return node.nodeType === 3 && !node.nodeValue.trim();
}

function unwrap(el) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}


// --- serialisation + whitespace -----------------------------------------

function serialize(doc, opts) {
  if (opts.bodyOnly) {
    return doc.body ? doc.body.innerHTML : doc.documentElement.outerHTML;
  }
  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : "<!DOCTYPE html>\n";
  return doctype + doc.documentElement.outerHTML;
}

// Collapse runs of whitespace, but keep <pre> / <code> / <textarea> content
// intact by carving it out first. The placeholders use Private-Use-Area
// characters so they cannot collide with legitimate HTML content.
const PH_OPEN = "";
const PH_CLOSE = "";

function collapseWhitespace(html) {
  const placeholders = [];
  const protect = (tag) => {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "gi");
    html = html.replace(re, (m) => {
      placeholders.push(m);
      return `${PH_OPEN}${placeholders.length - 1}${PH_CLOSE}`;
    });
  };
  protect("pre");
  protect("code");
  protect("textarea");

  html = html
    .replace(/>\s+</g, "><")             // whitespace between tags
    .replace(/[ \t]*\n[ \t\n]*/g, "\n")  // collapse blank lines
    .replace(/[ \t]{2,}/g, " ")          // runs of spaces
    .trim();

  const restoreRe = new RegExp(`${PH_OPEN}(\\d+)${PH_CLOSE}`, "g");
  return html.replace(restoreRe, (_, i) => placeholders[Number(i)]);
}


// --- helpers -------------------------------------------------------------

function byteLength(s) {
  return new TextEncoder().encode(s).length;
}

function pct(x) {
  return `${(x * 100).toFixed(1)}%`;
}
