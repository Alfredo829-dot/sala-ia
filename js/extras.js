// Sala IA v4.3 — Extras con librerías libres copiadas en /vendor (funcionan offline, sin CDN).
// PhotoSwipe (MIT) · idb-keyval (Apache-2.0) · Compressor.js (MIT) · Fuse.js (Apache-2.0) · marked (MIT) · DOMPurify (Apache-2.0/MPL-2.0)
import PhotoSwipe from "../vendor/photoswipe.esm.min.js";
import { get as idbGet, set as idbSet, del as idbDel, keys as idbKeys } from "../vendor/idb-keyval.js";
import Compressor from "../vendor/compressor.min.js";
import Fuse from "../vendor/fuse.min.mjs";
import { marked } from "../vendor/marked.esm.js";
import DOMPurify from "../vendor/purify.es.mjs";

/* ---------------- Visor de imágenes (PhotoSwipe): pellizco, doble toque, deslizar ---------------- */
export function openViewer(items, index = 0) {
  const list = (items || []).filter((it) => it && it.src);
  if (!list.length) return false;
  const dataSource = list.map((it) => ({
    src: it.src,
    width: it.width || 1600,
    height: it.height || 1200,
    alt: it.alt || "Imagen"
  }));
  const pswp = new PhotoSwipe({
    dataSource,
    index: Math.max(0, Math.min(index, dataSource.length - 1)),
    bgOpacity: 0.95,
    showHideAnimationType: "fade",
    loop: dataSource.length > 2,
    closeTitle: "Cerrar",
    zoomTitle: "Acercar",
    arrowPrevTitle: "Anterior",
    arrowNextTitle: "Siguiente",
    errorMsg: "No se pudo cargar la imagen"
  });
  // Ajusta el tamaño real cuando la imagen ya está cargada (para que el zoom sea correcto)
  pswp.on("contentLoad", (e) => {
    const c = e.content;
    const img = c.element;
    if (img && img.tagName === "IMG") {
      const fix = () => {
        if (img.naturalWidth && img.naturalHeight && (c.width !== img.naturalWidth || c.height !== img.naturalHeight)) {
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          if (c.slide && typeof c.slide.updateContentSize === "function") c.slide.updateContentSize(true);
        }
      };
      if (img.complete) fix(); else img.addEventListener("load", fix, { once: true });
    }
  });
  pswp.init();
  return true;
}

/* ---------------- Compresión de imágenes (Compressor.js) ---------------- */
function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

export function compressWithLib(file, maxDim = 1024, quality = 0.78) {
  return new Promise((resolve, reject) => {
    try {
      new Compressor(file, {
        quality,
        maxWidth: maxDim,
        maxHeight: maxDim,
        mimeType: "image/jpeg",
        checkOrientation: true,
        success: (result) => blobToDataURL(result).then(resolve, reject),
        error: reject
      });
    } catch (err) {
      reject(err);
    }
  });
}

/* ---------------- Imágenes en IndexedDB (idb-keyval) ----------------
   Las fotos se copian a IndexedDB. Si localStorage se llena y borra fotos viejas,
   se recuperan desde IndexedDB en vez de perderse. */
const IMG_PREFIX = "img:";
const AV_PREFIX = "av:";
let idbOk = typeof indexedDB !== "undefined";

function eachImageHolder(state, fn) {
  for (const r of state.rooms || []) {
    for (const m of r.messages || []) if (m.role === "user") fn(m, "msg");
    for (const a of r.agents || []) fn(a, "av");
  }
}

function keyOf(holder, kind) {
  return (kind === "av" ? AV_PREFIX : IMG_PREFIX) + holder.id;
}

// Copia a IndexedDB las fotos presentes en memoria (no borra nada).
// Toma una "foto" síncrona de las imágenes en memoria (antes de que localStorage borre alguna).
export function snapshotImages(state) {
  const snap = [];
  try {
    eachImageHolder(state, (h, kind) => {
      const data = kind === "av" ? h.avatar : h.image;
      if (h.id && typeof data === "string" && data.startsWith("data:image/")) snap.push([keyOf(h, kind), data]);
    });
  } catch {}
  return snap;
}

export async function backupImagesToIdb(state, snap = null) {
  if (!idbOk) return;
  try {
    const list = snap || snapshotImages(state);
    const jobs = list.map(([k, data]) => idbSet(k, data));
    await Promise.all(jobs);
  } catch {
    idbOk = false;
  }
}

// Devuelve a memoria las fotos que falten y existan en IndexedDB. Regresa cuántas recuperó.
export async function restoreImagesFromIdb(state) {
  if (!idbOk) return 0;
  let restored = 0;
  try {
    const holders = [];
    eachImageHolder(state, (h, kind) => {
      if (!h.id) return;
      const missing = kind === "av" ? !h.avatar : !h.image && h.imageDropped;
      if (missing) holders.push([h, kind]);
    });
    for (const [h, kind] of holders) {
      const data = await idbGet(keyOf(h, kind));
      if (typeof data === "string" && data.startsWith("data:image/")) {
        if (kind === "av") h.avatar = data;
        else { h.image = data; delete h.imageDropped; }
        restored++;
      }
    }
  } catch {
    idbOk = false;
  }
  return restored;
}

// Limpia de IndexedDB fotos de mensajes/agentes que ya no existen.
export async function pruneIdbImages(state) {
  if (!idbOk) return;
  try {
    const alive = new Set();
    eachImageHolder(state, (h, kind) => { if (h.id) alive.add(keyOf(h, kind)); });
    const all = await idbKeys();
    for (const k of all) {
      if (typeof k === "string" && (k.startsWith(IMG_PREFIX) || k.startsWith(AV_PREFIX)) && !alive.has(k)) await idbDel(k);
    }
  } catch {}
}

export async function idbImageStats() {
  if (!idbOk) return null;
  try {
    const all = await idbKeys();
    let n = 0, chars = 0;
    for (const k of all) {
      if (typeof k === "string" && (k.startsWith(IMG_PREFIX) || k.startsWith(AV_PREFIX))) {
        n++;
        const v = await idbGet(k);
        if (typeof v === "string") chars += v.length;
      }
    }
    return { count: n, kb: Math.round((chars * 0.75) / 1024) };
  } catch {
    return null;
  }
}

/* ---------------- Búsqueda en el historial (Fuse.js) ---------------- */
export function searchHistory(state, query, limit = 40) {
  const q = String(query || "").trim();
  if (q.length < 2) return [];
  const docs = [];
  for (const r of state.rooms || []) {
    docs.push({ roomId: r.id, roomName: r.name, roomEmoji: r.emoji || "💬", msgId: "", who: "Sala", text: (r.name || "") + " " + (r.topic || ""), at: r.updatedAt || 0, kind: "sala" });
    for (const m of r.messages || []) {
      if (!m.text || m.role === "system") continue;
      docs.push({ roomId: r.id, roomName: r.name, roomEmoji: r.emoji || "💬", msgId: m.id || "", who: m.role === "user" ? "Alfredo" : m.name || "Agente", text: m.text, at: m.at || 0, kind: "msg" });
    }
    for (const d of r.deliverables || []) {
      docs.push({ roomId: r.id, roomName: r.name, roomEmoji: r.emoji || "💬", msgId: "", who: "📦 " + (d.title || "Entregable"), text: (d.title || "") + "\n" + (d.content || ""), at: d.at || 0, kind: "deliv" });
    }
  }
  const fuse = new Fuse(docs, {
    keys: [{ name: "text", weight: 0.85 }, { name: "who", weight: 0.15 }],
    threshold: 0.35,
    ignoreLocation: true,
    ignoreDiacritics: true,
    minMatchCharLength: 2
  });
  return fuse.search(q, { limit }).map((res) => ({ ...res.item, snippet: makeSnippet(res.item.text, q) }));
}

function makeSnippet(text, q) {
  const t = String(text || "").replace(/\s+/g, " ");
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const words = norm(q).split(/\s+/).filter((w) => w.length >= 2);
  const nt = norm(t);
  let idx = -1;
  for (const w of words) { idx = nt.indexOf(w); if (idx >= 0) break; }
  if (idx < 0) return t.slice(0, 140) + (t.length > 140 ? "…" : "");
  const start = Math.max(0, idx - 50);
  const end = Math.min(t.length, idx + 100);
  return (start > 0 ? "…" : "") + t.slice(start, end) + (end < t.length ? "…" : "");
}

/* ---------------- Markdown seguro para entregables (marked + DOMPurify) ---------------- */
export function renderMarkdownSafe(md) {
  try {
    const html = marked.parse(String(md || ""), { gfm: true, breaks: true, async: false });
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "form", "input", "iframe", "object", "embed", "video", "audio", "img"],
      FORBID_ATTR: ["style", "srcset"],
      ALLOW_DATA_ATTR: false
    });
  } catch {
    return null;
  }
}

/* ---------------- Compartir desde el celular (Web Share API, sin librería) ---------------- */
export async function shareText(title, text) {
  if (!navigator.share) return false;
  try {
    await navigator.share({ title, text });
    return true;
  } catch (err) {
    return !!(err && err.name === "AbortError");
  }
}

export async function shareFile(filename, content, type) {
  try {
    if (!navigator.share || typeof File === "undefined") return false;
    const file = new File([content], filename, { type });
    if (navigator.canShare && !navigator.canShare({ files: [file] })) return false;
    await navigator.share({ files: [file], title: filename });
    return true;
  } catch (err) {
    return !!(err && err.name === "AbortError");
  }
}
