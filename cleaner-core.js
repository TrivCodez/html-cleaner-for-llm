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
  removeHeadMeta: true,       // drops <link>, most <meta>; keeps <title> + <meta name="description">
  removeComments: true,
  removeClass: true,
  removeStyle: true,
  removeData: true,
  removeAria: true,           // keeps aria-label / aria-labelledby
  removeEvents: true,
  removeMediaJunk: true,      // srcset, sizes, loading, nonce, integrity, etc.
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
      eventAttrs: 0, mediaJunkAttrs: 0,
      wrappersUnwrapped: 0,
    },
  };

  log.info("cleaning", { bytes: stats.inputBytes, opts });

  const doc = new DOMParser().parseFromString(html, "text/html");

  if (opts.removeComments) removeComments(doc, stats);
  dropElementsByTag(doc, opts, stats);
  if (opts.removeHeadMeta) trimHeadMeta(doc, stats);
  stripAttributes(doc, opts, stats);
  if (opts.collapseWrappers) collapseWrappers(doc, stats);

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
      }
    }
  }
  log.debug("stripped attrs", stats.removed);
}


// --- wrapper collapse ----------------------------------------------------

// Unwrap <div>/<span>/<section> with no remaining attributes whose contents
// are a single element child. Runs multiple passes because each unwrap can
// expose another.
function collapseWrappers(doc, stats) {
  let changed = true;
  let passes = 0;
  while (changed && passes < 8) {
    changed = false;
    passes++;
    const candidates = doc.querySelectorAll([...WRAPPER_TAGS].join(","));
    for (const el of candidates) {
      if (!isUnwrappable(el)) continue;
      unwrap(el);
      stats.removed.wrappersUnwrapped++;
      changed = true;
    }
  }
  log.debug("wrapper passes", passes, "unwrapped", stats.removed.wrappersUnwrapped);
}

function isUnwrappable(el) {
  if (!WRAPPER_TAGS.has(el.tagName.toLowerCase())) return false;
  if (el.attributes.length > 0) return false;       // any surviving attr = meaningful

  const children = [...el.childNodes].filter(n => !isBlankText(n));
  if (children.length !== 1) return false;
  return children[0].nodeType === 1;                // ELEMENT_NODE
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
