// UI wiring. Core logic lives in cleaner-core.js.

import { cleanHtml } from "./cleaner-core.js";

const log = {
  debug: (...a) => console.debug("[ui]", ...a),
  info:  (...a) => console.info("[ui]", ...a),
  warn:  (...a) => console.warn("[ui]", ...a),
};

const $ = (sel) => document.querySelector(sel);

const els = {
  input:      $("#input"),
  output:     $("#output"),
  inStat:     $("#inputStats"),
  outStat:    $("#outputStats"),
  summary:    $("#summary"),
  file:       $("#file"),
  loadFile:   $("#loadFile"),
  clearInput: $("#clearInput"),
  copy:       $("#copy"),
  download:   $("#download"),
};

const optionCheckboxes = [...document.querySelectorAll("input[data-opt]")];

function currentOpts() {
  const o = {};
  for (const cb of optionCheckboxes) o[cb.dataset.opt] = cb.checked;
  return o;
}

function run() {
  const input = els.input.value;
  if (!input.trim()) {
    els.output.value = "";
    els.inStat.textContent = "—";
    els.outStat.textContent = "—";
    els.summary.hidden = true;
    return;
  }
  try {
    const t0 = performance.now();
    const { html, stats } = cleanHtml(input, currentOpts());
    const ms = performance.now() - t0;
    els.output.value = html;
    els.inStat.textContent = fmtBytes(stats.inputBytes);
    const reduction = 1 - stats.outputBytes / Math.max(stats.inputBytes, 1);
    els.outStat.textContent = `${fmtBytes(stats.outputBytes)}  •  ${pct(reduction)} smaller  •  ${ms.toFixed(0)} ms`;
    renderSummary(stats);
  } catch (err) {
    log.warn("clean failed", err);
    els.output.value = "";
    els.summary.hidden = false;
    els.summary.innerHTML = `<span class="warn">error: ${escapeHtml(err.message)}</span>`;
  }
}

function renderSummary(stats) {
  const r = stats.removed;
  const rows = [
    ["scripts",            r.scripts],
    ["styles",             r.styles],
    ["svgs",               r.svgs],
    ["noscript",           r.noscript],
    ["iframes",            r.iframes],
    ["links",              r.links],
    ["metas",              r.metas],
    ["comments",           r.comments],
    ["class attrs",        r.classAttrs],
    ["style attrs",        r.styleAttrs],
    ["data-* attrs",       r.dataAttrs],
    ["aria-* attrs",       r.ariaAttrs],
    ["event attrs",        r.eventAttrs],
    ["media-junk attrs",   r.mediaJunkAttrs],
    ["framework attrs",    r.frameworkAttrs],
    ["wrappers unwrapped", r.wrappersUnwrapped],
    ["empty elements",     r.emptyElements],
  ].filter(([, v]) => v > 0);

  els.summary.hidden = false;
  if (!rows.length) {
    els.summary.innerHTML = `<span class="ok">nothing removed &mdash; input was already clean</span>`;
    return;
  }
  const line = rows.map(([k, v]) => `${k}: ${v}`).join("  •  ");
  els.summary.innerHTML = `<span class="ok">removed</span>  ${line}`;
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function pct(x) {
  return `${(x * 100).toFixed(1)}%`;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}


// --- event hookup --------------------------------------------------------

let debounceHandle = null;
function scheduleRun() {
  clearTimeout(debounceHandle);
  debounceHandle = setTimeout(run, 120);
}

els.input.addEventListener("input", scheduleRun);
for (const cb of optionCheckboxes) cb.addEventListener("change", run);

els.loadFile.addEventListener("click", () => els.file.click());
els.file.addEventListener("change", async () => {
  const f = els.file.files && els.file.files[0];
  if (!f) return;
  log.info("loading file", { name: f.name, size: f.size });
  els.input.value = await f.text();
  run();
});

els.clearInput.addEventListener("click", () => {
  els.input.value = "";
  run();
});

els.copy.addEventListener("click", async () => {
  if (!els.output.value) return;
  try {
    await navigator.clipboard.writeText(els.output.value);
    const prev = els.copy.textContent;
    els.copy.textContent = "Copied";
    setTimeout(() => (els.copy.textContent = prev), 1200);
  } catch (err) {
    log.warn("clipboard failed, falling back to select", err);
    els.output.select();
    document.execCommand("copy");
  }
});

els.download.addEventListener("click", () => {
  if (!els.output.value) return;
  const blob = new Blob([els.output.value], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "cleaned.html";
  a.click();
  URL.revokeObjectURL(url);
});

window.cleanHtml = cleanHtml;
