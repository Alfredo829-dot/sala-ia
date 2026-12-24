// Sala IA v3 — Herramientas de los agentes: búsqueda, calculadora segura, pizarra y votos.
import { aiWebSearch } from "./api.js";
import { uid } from "./store.js";

const TOOLS_PREF = "sala_ia_tools_v1";

export function toolsEnabled() {
  try {
    return localStorage.getItem(TOOLS_PREF) !== "off";
  } catch {
    return true;
  }
}
export function setToolsEnabled(on) {
  localStorage.setItem(TOOLS_PREF, on ? "on" : "off");
}

/* ---------------- Calculadora segura (sin eval) ---------------- */

export function safeCalc(expr) {
  let s = String(expr || "")
    .replace(/\u00d7/g, "*")
    .replace(/[\u00f7]/g, "/")
    .replace(/\u2212/g, "-")
    .replace(/(\d),(\d{3})(?!\d)/g, "$1$2") // 1,500 -> 1500
    .replace(/(\d),(\d)/g, "$1.$2") // coma decimal
    .replace(/(\d+(?:\.\d+)?)\s*%/g, "($1/100)")
    .replace(/\s+de\s+/g, " * ")
    .replace(/\^/g, "**")
    .toLowerCase();
  if (s.length > 200) throw new Error("Expresión muy larga");
  const tokens = [];
  const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?)|(\*\*|[+\-*/%()])|([a-z]+))/y;
  let pos = 0;
  while (pos < s.length) {
    if (/^\s*$/.test(s.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(s);
    if (!m || m.index !== pos) throw new Error("Carácter no permitido");
    if (m[1] !== undefined) tokens.push({ t: "num", v: parseFloat(m[1]) });
    else if (m[2] !== undefined) tokens.push({ t: m[2] });
    else tokens.push({ t: "id", v: m[3] });
    pos = re.lastIndex;
  }
  let i = 0;
  const peek = () => tokens[i];
  const eat = (t) => {
    if (tokens[i] && tokens[i].t === t) {
      i++;
      return true;
    }
    return false;
  };
  const FUNCS = {
    sqrt: Math.sqrt, raiz: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
    ln: Math.log, log: Math.log10, sin: Math.sin, cos: Math.cos, tan: Math.tan
  };
  function primary() {
    const tk = peek();
    if (!tk) throw new Error("Expresión incompleta");
    if (tk.t === "num") { i++; return tk.v; }
    if (eat("(")) {
      const v = additive();
      if (!eat(")")) throw new Error("Falta )");
      return v;
    }
    if (tk.t === "id") {
      i++;
      if (tk.v === "pi") return Math.PI;
      if (tk.v === "e") return Math.E;
      const f = FUNCS[tk.v];
      if (!f) throw new Error("Función desconocida: " + tk.v);
      if (!eat("(")) throw new Error("Falta (");
      const v = additive();
      if (!eat(")")) throw new Error("Falta )");
      return f(v);
    }
    throw new Error("Expresión inválida");
  }
  function power() {
    const base = primary();
    if (eat("**")) {
      const exp = unary();
      return Math.pow(base, exp);
    }
    return base;
  }
  function unary() {
    if (eat("-")) return -unary();
    if (eat("+")) return unary();
    return power();
  }
  function multiplicative() {
    let v = unary();
    for (;;) {
      if (eat("*")) v *= unary();
      else if (eat("/")) v /= unary();
      else if (eat("%")) v %= unary();
      else return v;
    }
  }
  function additive() {
    let v = multiplicative();
    for (;;) {
      if (eat("+")) v += multiplicative();
      else if (eat("-")) v -= multiplicative();
      else return v;
    }
  }
  const result = additive();
  if (i !== tokens.length) throw new Error("Sobran símbolos");
  if (!Number.isFinite(result)) throw new Error("Resultado no válido");
  return Math.abs(result) < 1e-12 ? 0 : Number(result.toPrecision(12));
}

export function formatNumber(n) {
  try {
    return Number(n).toLocaleString("es-MX", { maximumFractionDigits: 6 });
  } catch {
    return String(n);
  }
}

/* ---------------- Búsqueda: IA en vivo + Wikipedia ---------------- */

function stripHtml(h) {
  return String(h || "").replace(/&{2,}[\d.;&\s]*&{2,}/g, "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#\d+;/g, "").trim();
}

const STOP_RECOLECTOR = new Set("el la los las de del un una unos unas y o en por para con que qué cual cuál como cómo es son al a su sus se lo mi tu the of and to in on for a an is".split(" "));
function norm(w) {
  return String(w || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9ñ ]/g, " ");
}
function keywords(q) {
  return norm(q).split(/\s+/).filter((w) => w.length > 2 && !STOP_RECOLECTOR.has(w) && !/^\d{4}$/.test(w) && !GENERIC.has(w));
}
// Palabras que casi cualquier consulta de datos trae y no distinguen el tema
const GENERIC = new Set("actual actuales estimada estimado estimadas cuantos cuantas cuanto cuanta numero cifra cifras dato datos hoy actualmente pais mundo".split(" "));
const SYN = { poblacion: ["demografia"], habitantes: ["demografia", "poblacion"], habitante: ["demografia", "poblacion"] };
function variants(k) {
  const base = [k];
  if (k.endsWith("s") && k.length > 4) base.push(k.slice(0, -1));
  for (const b of [...base]) for (const x of SYN[b] || []) base.push(x);
  return base;
}

// Páginas probables por patrón ("población de México" -> "Demografía de México"), para que salgan aunque la búsqueda las ordene abajo
function guessTitles(query, lang) {
  const n = norm(query);
  const out = [];
  const demo = lang === "es" ? "Demografía de " : "Demographics of ";
  const m = n.match(/(?:poblacion|habitantes|demografia)\s+(?:(?:actual|estimada|total)\s+)?(?:(?:de|del|en)\s+)?(?:la |el |los |las )?([a-zñ ]+?)(?:\s+\d{4}|\s+actual|\s+hoy|$)/);
  if (m) {
    const place = m[1].trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
    if (place) out.push(demo + place);
  }
  const caps = []; void String(query).match(/\b[A-ZÁÉÍÓÚÑ][a-záéíóúñ]{2,}\b/g) || [];
  for (const c of caps) if (!STOP_RECOLECTOR.has(norm(c)) && !GENERIC.has(norm(c))) out.push(c);
  return [...new Set(out)].slice(0, 4);
}

async function guessPages(query, lang, signal) {
  const titles = guessTitles(query, lang);
  if (!titles.length) return [];
  try {
    const url = "https://" + lang + ".wikipedia.org/w/api.php?action=query&titles=" + encodeURIComponent(titles.join("|")) + "&redirects=1" +
      "&prop=extracts&exintro=1&explaintext=1&exchars=600&format=json&origin=*";
    const res = await fetch(url, { signal });
    const data = await res.json();
    return Object.values(data?.query?.pages || {})
      .filter((pg) => !pg.missing && pg.extract)
      .map((pg) => ({ title: pg.title, extract: stripHtml(pg.extract), score: 100, url: "https://" + lang + ".wikipedia.org/wiki/" + encodeURIComponent(pg.title.replace(/ /g, "_")) }));
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    return [];
  }
}

// Quita palabras de pregunta que desvían la búsqueda ("quién ganó" -> páginas que empiezan con "¿Quién...")
function cleanQuery(q) {
  const drop = new Set("quien quienes gano ganaron cual cuales dime dame saber".split(" "));
  const words = String(q).replace(/[¿?¡!]/g, " ").split(/\s+/).filter((w) => w && !drop.has(norm(w).trim()));
  return words.length ? words.join(" ") : q;
}

async function wikiSearch(query, lang, signal) {
  const sUrl =
    `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQuery(query))}` +
    `&srlimit=10&format=json&origin=*`;
  const sRes = await fetch(sUrl, { signal });
  if (!sRes.ok) throw new Error("Wikipedia HTTP " + sRes.status);
  const sData = await sRes.json();
  const hits = (sData?.query?.search || []).map((h, i) => ({ title: h.title, pageid: h.pageid, index: i + 1, snippet: h.snippet }));
  if (!hits.length) return [];
  let extracts = {};
  try {
    const eUrl =
      `https://${lang}.wikipedia.org/w/api.php?action=query&pageids=${hits.map((h) => h.pageid).join("|")}` +
      `&prop=extracts&exintro=1&explaintext=1&exchars=450&format=json&origin=*`;
    const eRes = await fetch(eUrl, { signal });
    const eData = await eRes.json();
    extracts = eData?.query?.pages || {};
  } catch (e) {
    if (e?.name === "AbortError") throw e;
  }
  const kws = keywords(query);
  return hits
    .map((h) => {
      const extract = stripHtml(extracts[h.pageid]?.extract || h.snippet || "");
      const nt = norm(h.title);
      const titleWords = nt.split(/\s+/);
      const ex = norm(extract);
      let score = 0;
      let matched = 0;
      for (const k of kws) {
        let hit = false;
        const vs = variants(k);
        if (vs.some((v) => titleWords.includes(v))) { score += 3; hit = true; }
        else if (vs.some((v) => nt.includes(v))) { score += 2; hit = true; }
        if (vs.some((v) => ex.includes(v))) { score += 1; hit = true; }
        if (hit) matched++;
      }
      // Premia las páginas que cubren más palabras de la consulta (ej. "población" + "México")
      if (kws.length > 1) score += matched * matched * 1.5;
      // Penaliza títulos con muchas palabras ajenas a la consulta (ej. "Población migrante de México")
      const kwAll = kws.flatMap(variants);
      const extra = titleWords.filter((w) => w.length > 2 && !STOP_RECOLECTOR.has(w) && !kwAll.some((k) => w.includes(k) || k.includes(w))).length;
      score -= extra * 1.2;
      score -= h.index * 0.1;
      return { title: h.title, extract, score, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, "_"))}` };
    })
    .filter((p) => p.extract)
    .sort((a, b) => b.score - a.score);
}

const searchCache = new Map();

async function ddgInstant(q, signal) {
  const d = await fetchJsonT("https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&kl=mx-es&q=" + encodeURIComponent(q), signal);
  const out = [];
  const abs = d.AbstractText || d.Abstract;
  if (abs) out.push({ text: String(abs).slice(0, 500), url: d.AbstractURL || "" });
  if (d.Answer && typeof d.Answer === "string") out.push({ text: String(d.Answer).slice(0, 300), url: "" });
  const rel = [];
  for (const t of d.RelatedTopics || []) {
    if (t.Text) rel.push(t);
    else if (Array.isArray(t.Topics)) rel.push(...t.Topics.filter((x) => x.Text));
  }
  for (const t of rel.slice(0, 3)) out.push({ text: String(t.Text).slice(0, 240), url: t.FirstURL || "" });
  return out.slice(0, 4);
}

async function hnSearch(q, signal) {
  const d = await fetchJsonT("https://hn.algolia.com/api/v1/search?hitsPerPage=3&query=" + encodeURIComponent(q), signal);
  return (d.hits || []).filter((h) => h.title).slice(0, 3).map((h) => ({
    text: h.title + (h.points != null ? " (" + h.points + " puntos, " + (h.num_comments || 0) + " comentarios)" : ""),
    url: h.url || ("https://news.ycombinator.com/item?id=" + h.objectID)
  }));
}

function searchLinks(q) {
  const e = encodeURIComponent(q);
  return [
    { label: "🔍 Google", url: "https://www.google.com/search?q=" + e },
    { label: "🦆 DuckDuckGo", url: "https://duckduckgo.com/?q=" + e },
    { label: "📰 Noticias", url: "https://news.google.com/search?q=" + e }
  ];
}

/** Búsqueda abierta multi-fuente: IA (Groq/Gemini) si está disponible + DuckDuckGo + Wikipedia ES/EN + Hacker News. */
export async function webSearch(query, signal = null) {
  const q = String(query || "").trim().slice(0, 200);
  const links = searchLinks(q);
  if (!q) return { ok: false, text: "Consulta vacía", source: "", sources: [], links };
  if (searchCache.has(q.toLowerCase())) return searchCache.get(q.toLowerCase());
  const parts = [];
  const used = [];
  const sources = [];
  const safe = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) throw Object.assign(new Error("Cancelado por el usuario"), { name: "AbortError" });
      return null;
    }
  };
  const ai = await safe(() => aiWebSearch(q, signal));
  if (ai && ai.text) {
    parts.push("[" + (ai.source || "Búsqueda con IA") + "]\n" + ai.text.slice(0, 900));
    used.push(ai.source || "IA");
    for (const u of ai.sources || []) if (typeof u === "string") sources.push(u);
  }
  const [ddg, wikiEs, wikiEn, hn] = await Promise.all([
    safe(() => ddgInstant(q, signal)),
    safe(() => wikiSearch(q, "es", signal)),
    safe(() => wikiSearch(q, "en", signal)),
    safe(() => hnSearch(q, signal))
  ]);
  if (ddg && ddg.length) {
    parts.push("[DuckDuckGo]\n" + ddg.map((x) => "• " + x.text).join("\n"));
    used.push("DuckDuckGo");
    for (const x of ddg) if (/^https?:/.test(x.url)) sources.push(x.url);
  }
  let wiki = (wikiEs || []).slice(0, 2).map((p) => ({ ...p, lang: "es" }));
  if (!wiki.length) wiki = (wikiEn || []).slice(0, 2).map((p) => ({ ...p, lang: "en" }));
  else if (wikiEn && wikiEn.length && wiki.length < 2) wiki.push({ ...wikiEn[0], lang: "en" });
  if (wiki.length) {
    parts.push("[Wikipedia]\n" + wiki.map((p) => "• " + p.title + ": " + String(p.extract || "").slice(0, 380)).join("\n"));
    used.push("Wikipedia (" + [...new Set(wiki.map((p) => p.lang))].join("/") + ")");
    for (const p of wiki) sources.push(p.url);
  }
  if (hn && hn.length) {
    parts.push("[Hacker News]\n" + hn.map((x) => "• " + x.text).join("\n"));
    used.push("Hacker News");
    for (const x of hn) if (/^https?:/.test(x.url)) sources.push(x.url);
  }
  const result = parts.length
    ? { ok: true, text: parts.join("\n\n").slice(0, 2600), source: used.join(" + "), sources: [...new Set(sources)].slice(0, 6), links }
    : { ok: false, text: "No se encontraron resultados.", source: "", sources: [], links };
  searchCache.set(q.toLowerCase(), result);
  return result;
}

/* ---------------- Etiquetas de herramientas en las respuestas ---------------- */

const TAG_RE = /\[\[?\s*(BUSCAR|CALC|NOTA|VOTO|TAREA|HECHO|IMG|WEB)\s*:\s*([^\]\n]+?)\s*\]?\]/gi;

// [[ENTREGABLE: Título | contenido]] — el contenido puede tener varias líneas; termina en ]] o al final del texto
const ENTREGABLE_RE = /\[\[?\s*ENTREGABLE\s*:\s*([\s\S]*?)(?:\]\]|$)/gi;

export function extractDeliverables(text) {
  const deliverables = [];
  const clean = String(text || "").replace(ENTREGABLE_RE, (_, body) => {
    const raw = String(body || "").trim();
    if (!raw) return "";
    let title = "Entregable";
    let content = raw;
    const pipe = raw.indexOf("|");
    const nl = raw.indexOf("\n");
    if (pipe >= 0 && (nl < 0 || pipe < nl) && pipe < 120) {
      title = raw.slice(0, pipe).trim() || title;
      content = raw.slice(pipe + 1).trim();
    } else if (nl > 0 && nl < 120) {
      title = raw.slice(0, nl).replace(/[:：]\s*$/, "").trim() || title;
      content = raw.slice(nl + 1).trim();
    }
    content = content.replace(/^```(?:markdown|md|html)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim();
    if (content) deliverables.push({ title: title.slice(0, 120), content: content.slice(0, 20000) });
    return "";
  });
  return { clean: clean.trim(), deliverables };
}

export function isHtmlDeliverable(content) {
  return /<!doctype html|<html[\s>]|<(?:div|section|body|h1|table|style)[\s>]/i.test(String(content || ""));
}

export function extractTags(text) {
  const tags = [];
  const clean = String(text || "").replace(TAG_RE, (_, kind, arg) => {
    tags.push({ kind: kind.toUpperCase(), arg: arg.trim() });
    return "";
  });
  return { clean: clean.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), tags };
}

export function findSearchTag(text) {
  const { tags } = extractTags(text);
  const t = tags.find((x) => x.kind === "BUSCAR");
  return t ? t.arg : null;
}

/* ---------------- Tareas de Alfredo ---------------- */

export function ensureWork(room) {
  room.tasks = Array.isArray(room.tasks) ? room.tasks : [];
  room.deliverables = Array.isArray(room.deliverables) ? room.deliverables : [];
  room.taskSeq = Math.max(Number(room.taskSeq) || 0, ...room.tasks.map((t) => Number(t.n) || 0));
}

export function addTask(room, text, by = "Alfredo") {
  ensureWork(room);
  const t = String(text || "").replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim().slice(0, 300);
  if (!t) return null;
  room.taskSeq += 1;
  const task = { id: uid("t"), n: room.taskSeq, text: t, status: "pending", by, at: Date.now() };
  room.tasks.push(task);
  return task;
}

/** Agrega una o varias tareas (una por línea). */
export function addTasksFromText(room, text, by = "Alfredo") {
  return String(text || "").split(/\n+/).map((l) => addTask(room, l, by)).filter(Boolean);
}

export function pendingTasks(room) {
  return (room.tasks || []).filter((t) => t.status !== "done");
}

function findTask(room, ref) {
  const raw = String(ref || "").trim();
  const num = /#?\s*(\d+)/.exec(raw);
  if (num) {
    const n = Number(num[1]);
    const byN = room.tasks.find((t) => t.n === n);
    if (byN) return byN;
  }
  const norm = raw.toLowerCase().replace(/#\d+/g, "").trim();
  if (norm.length >= 4) {
    return room.tasks.find((t) => t.status !== "done" && (t.text.toLowerCase().includes(norm) || norm.includes(t.text.toLowerCase()))) || null;
  }
  return null;
}

/** Aplica CALC / NOTA / VOTO / TAREA / HECHO / ENTREGABLE y devuelve { text, tools, deliverables } listo para mostrar. */
export function applyLocalTools(room, speaker, text, enabled = true) {
  ensureWork(room);
  const ent = extractDeliverables(text);
  const { clean, tags } = extractTags(ent.clean);
  const tools = [];
  const deliverables = [];
  const autonomous = room.mode === "autonomous";
  const workOn = enabled || autonomous;
  if (!enabled && !autonomous) return { text: clean, tools, deliverables };
  room.board = Array.isArray(room.board) ? room.board : [];
  room.votes = Array.isArray(room.votes) ? room.votes : [];
  let calcCount = 0;
  for (const tag of tags) {
    if (!enabled && !["TAREA", "HECHO"].includes(tag.kind)) continue;
    if (tag.kind === "CALC" && calcCount < 2) {
      calcCount++;
      try {
        const v = safeCalc(tag.arg);
        tools.push({ type: "calc", label: `🧮 ${tag.arg} = ${formatNumber(v)}` });
      } catch {
        tools.push({ type: "calc", label: `🧮 ${tag.arg} = (no se pudo calcular)`, bad: true });
      }
    } else if (tag.kind === "NOTA") {
      const note = tag.arg.slice(0, 240);
      room.board.push({ id: uid("n"), text: note, by: speaker.name, emoji: speaker.emoji, color: speaker.color, at: Date.now() });
      if (room.board.length > 80) room.board = room.board.slice(-80);
      tools.push({ type: "nota", label: "📝 Anotó en pizarra", detail: note });
    } else if (tag.kind === "VOTO") {
      const option = tag.arg.slice(0, 80);
      room.votes = room.votes.filter((v) => v.agentId !== speaker.id);
      room.votes.push({ agentId: speaker.id, by: speaker.name, emoji: speaker.emoji, color: speaker.color, option, at: Date.now() });
      tools.push({ type: "voto", label: `🗳️ Votó: ${option}` });
    } else if (tag.kind === "TAREA" && workOn) {
      const alfredoHasTasks = room.tasks.some((t) => t.by === "Alfredo");
      if (!autonomous) continue;
      if (alfredoHasTasks) continue;
      if (room.tasks.length >= 8) continue;
      const task = addTask(room, tag.arg, speaker.name);
      if (task) tools.push({ type: "tarea", label: `➕ Propuso tarea #${task.n}`, detail: task.text });
    } else if (tag.kind === "HECHO" && workOn) {
      const task = findTask(room, tag.arg);
      if (task && task.status !== "done") {
        task.status = "done";
        task.doneBy = speaker.name;
        task.doneAt = Date.now();
        tools.push({ type: "hecho", label: `✅ Terminó tarea #${task.n}`, detail: task.text });
      } else if (task) {
        tools.push({ type: "hecho", label: `✅ Tarea #${task.n} ya estaba hecha` });
      }
    }
  }
  if (workOn) {
    for (const d of ent.deliverables.slice(0, 2)) {
      const item = {
        id: uid("d"),
        title: d.title,
        content: d.content,
        format: isHtmlDeliverable(d.content) ? "html" : "md",
        by: speaker.name,
        emoji: speaker.emoji,
        color: speaker.color,
        at: Date.now()
      };
      room.deliverables.push(item);
      if (room.deliverables.length > 40) room.deliverables = room.deliverables.slice(-40);
      deliverables.push(item);
    }
  }
  return { text: clean, tools, deliverables };
}

export function voteTally(room) {
  const map = new Map();
  for (const v of room.votes || []) {
    const key = v.option.trim().toLowerCase();
    if (!map.has(key)) map.set(key, { option: v.option.trim(), voters: [] });
    map.get(key).voters.push(v);
  }
  return [...map.values()].sort((a, b) => b.voters.length - a.voters.length);
}

export function pizarraCount(room) {
  return (room.board?.length || 0) + (room.votes?.length || 0) + pendingTasks(room).length + (room.deliverables?.length || 0);
}

export function pizarraSummaryText(room) {
  const lines = [`📝 Pizarra — ${room.name}`, `Tema: ${room.topic || "(sin tema)"}`, ""];
  if ((room.tasks || []).length) {
    lines.push("✅ Mis tareas:");
    for (const t of room.tasks) lines.push(`- ${t.status === "done" ? "[x]" : "[ ]"} #${t.n} ${t.text}`);
    lines.push("");
  }
  if ((room.deliverables || []).length) {
    lines.push("📦 Entregables:");
    for (const d of room.deliverables) lines.push(`- ${d.title} (${d.by})`);
    lines.push("");
  }
  const tally = voteTally(room);
  if (tally.length) {
    lines.push("🗳️ Votación:");
    for (const t of tally) lines.push(`- ${t.option}: ${t.voters.length} (${t.voters.map((v) => v.by).join(", ")})`);
    lines.push("");
  }
  if ((room.board || []).length) {
    lines.push("📌 Notas:");
    for (const n of room.board) lines.push(`- ${n.text} — ${n.by}`);
  }
  if (!tally.length && !(room.board || []).length && !(room.tasks || []).length && !(room.deliverables || []).length) lines.push("(La pizarra está vacía)");
  return lines.join("\n");
}


/* ---------------- 🖼️ Búsqueda de imágenes relacionadas (v4.1) ---------------- */
const imgCache = new Map();

function imageLinks(q) {
  const e = encodeURIComponent(q);
  return [
    { label: "🔍 Google Imágenes", url: "https://www.google.com/search?tbm=isch&safe=active&q=" + e },
    { label: "📌 Pinterest", url: "https://www.pinterest.com/search/pins/?q=" + e },
    { label: "🦆 DuckDuckGo Imágenes", url: "https://duckduckgo.com/?iax=images&ia=images&kp=1&q=" + e },
    { label: "🅱️ Bing Imágenes", url: "https://www.bing.com/images/search?adlt=strict&q=" + e }
  ];
}

async function fetchJsonT(url, signal, ms = 9000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  const onA = () => ctrl.abort();
  if (signal) signal.addEventListener("abort", onA, { once: true });
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally {
    clearTimeout(t);
    if (signal) signal.removeEventListener("abort", onA);
  }
}

const IMG_OK = /\.(jpe?g|png|webp|gif)$/i;

async function commonsImages(q, signal) {
  const url = "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=" +
    encodeURIComponent(q) + "&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=640&format=json&origin=*";
  const d = await fetchJsonT(url, signal);
  const pages = Object.values(d?.query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
  const out = [];
  for (const p of pages) {
    const ii = p.imageinfo && p.imageinfo[0];
    if (!ii) continue;
    const title = String(p.title || "").replace(/^File:/, "");
    if (!IMG_OK.test(title) || /svg|tiff/i.test(ii.mime || "")) continue;
    const meta = JSON.stringify(ii.extmetadata || {});
    if (isUnsafeImageQuery(title + " " + meta)) continue;
    const thumb = ii.thumburl || ii.url;
    if (!/^https:/.test(thumb || "")) continue;
    out.push({ url: thumb, full: ii.thumburl && ii.thumbwidth >= 640 ? ii.thumburl : thumb, title: title.replace(/\.[a-z]+$/i, ""), sourceUrl: ii.descriptionurl || ("https://commons.wikimedia.org/wiki/" + encodeURIComponent(p.title)), source: "Wikimedia Commons" });
    if (out.length >= 2) break;
  }
  return out;
}

async function wikiPageImages(q, signal) {
  const out = [];
  for (const lang of ["es", "en"]) {
    try {
      const url = "https://" + lang + ".wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=5&gsrsearch=" + encodeURIComponent(q) +
        "&prop=pageimages&piprop=thumbnail|original&pithumbsize=640&format=json&origin=*";
      const d = await fetchJsonT(url, signal);
      const pages = Object.values(d?.query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
      for (const p of pages) {
        const th = p.thumbnail && p.thumbnail.source;
        if (!th || !/^https:/.test(th) || /\.svg/i.test(th)) continue;
        if (isUnsafeImageQuery(p.title)) continue;
        if (out.some((x) => x.url === th)) continue;
        out.push({ url: th, full: (p.original && p.original.source && (p.original.width || 0) <= 1600 ? p.original.source : th), title: p.title, sourceUrl: "https://" + lang + ".wikipedia.org/wiki/" + encodeURIComponent(String(p.title).replace(/ /g, "_")), source: "Wikipedia" });
        if (out.length >= 2) return out;
      }
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    if (out.length) return out;
  }
  return out;
}

async function openverseImages(q, signal) {
  const d = await fetchJsonT("https://api.openverse.org/v1/images/?mature=false&page_size=5&q=" + encodeURIComponent(q), signal);
  const out = [];
  for (const it of d?.results || []) {
    const th = it.thumbnail || it.url;
    if (!th || !/^https:/.test(th)) continue;
    if (it.mature || isUnsafeImageQuery((it.title || "") + " " + (it.tags || []).map((t) => t.name || "").join(" "))) continue;
    out.push({ url: th, full: th, title: it.title || q, sourceUrl: it.foreign_landing_url || it.url, source: "Openverse" });
    if (out.length >= 2) break;
  }
  return out;
}

/** Busca 1–2 imágenes reales relacionadas. Siempre incluye el link a Google Imágenes. */
const UNSAFE_IMG_RE = /\b(niñ[oa]s?|menor(es)? de edad|child|kid|teen|lolicon|jailbait|child porn\w*|cp infantil|sin consentimiento|non-?consensual|violaci[oó]n|rape)\b/i;

export function isUnsafeImageQuery(q) {
  return UNSAFE_IMG_RE.test(String(q || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || UNSAFE_IMG_RE.test(String(q || ""));
}

/** Genera una imagen con Perchance (gratis, sin llave) vía su Image API en iframe. */
export function generatePerchanceImage(prompt, signal = null) {
  return new Promise((resolve) => {
    const q = String(prompt || "").trim().slice(0, 300);
    if (!q || typeof document === "undefined") return resolve(null);
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;border:0";
    iframe.setAttribute("aria-hidden", "true");
    const params = new URLSearchParams({
      prompt: q + ", casual photo, natural lighting, candid snapshot, anatomically correct, correct hands with five fingers, symmetrical face, detailed eyes, sharp focus, high quality",
      negativePrompt: "deformed, deformation, distorted, bad anatomy, bad hands, extra fingers, missing fingers, fused fingers, extra limbs, missing limbs, mutated, disfigured, ugly, blurry, low quality, distorted face, asymmetrical eyes, crossed eyes, extra arms, extra legs, long neck, cropped, out of frame, duplicate, watermark, text",
      guidanceScale: "7",
      resolution: "768x768",
      format: "json"
    });
    iframe.src = "https://perchance.org/perchance-ai-api?" + params.toString();
    let done = false;
    const finish = (val) => {
      if (done) return; done = true;
      window.removeEventListener("message", onMsg);
      clearTimeout(timer);
      iframe.remove();
      resolve(val);
    };
    const onMsg = (ev) => {
      if (!/perchance\.org$/.test(new URL(ev.origin).hostname)) return;
      const d = ev.data || {};
      const url = d.url || d.imageUrl || d.dataUrl || (d.result && (d.result.url || d.result.dataUrl));
      if (url && /^https:|^data:image\//.test(url)) finish({ url, full: url, title: q, sourceUrl: "https://perchance.org/ai-text-to-image-generator", source: "Perchance" });
      else if (d.ok === false || d.error) finish(null);
    };
    const timer = setTimeout(() => finish(null), 30000);
    if (signal) signal.addEventListener("abort", () => finish(null), { once: true });
    window.addEventListener("message", onMsg);
    document.body.appendChild(iframe);
  });
}

export async function searchImages(query, signal = null, opts = {}) {
  const q = String(query || "").trim().slice(0, 120);
  if (isUnsafeImageQuery(q)) {
    return { query: q, images: [], googleUrl: "", source: "", blocked: true, links: [] };
  }
  const googleUrl = "https://www.google.com/search?tbm=isch&safe=active&q=" + encodeURIComponent(q);
  if (!q) return { query: q, images: [], googleUrl, source: "", links: imageLinks(q) };
  if (imgCache.has(q.toLowerCase())) return imgCache.get(q.toLowerCase());
  // En vez de buscar fotos: los agentes GENERAN la imagen en Perchance
  let gens = await Promise.all([0, 1, 2, 3].map(() => generatePerchanceImage(q, signal)));
  let images = gens.filter(Boolean);
  if (!images.length) {
    // Respaldo de la casa: generador propio (pollinations) que sí devuelve la imagen directo
    const full = q + ", casual photo, natural lighting, candid snapshot, anatomically correct, correct hands with five fingers, symmetrical face, sharp focus";
    const neg = "deformed, bad anatomy, bad hands, extra fingers, extra limbs, mutated, blurry, distorted face, watermark, text";
    images = [0, 1, 2, 3].map(() => {
      const seed = Math.floor(Math.random() * 1e9);
      const url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(full) + "?width=768&height=768&seed=" + seed + "&nologo=true&negative=" + encodeURIComponent(neg);
      return { url, full: url, title: q, sourceUrl: "./generador.html", source: "Generador de la casa" };
    });
  }
  const gen = images[0];
  const result = { query: q, images, googleUrl, source: images.length ? images[0].source : "", links: imageLinks(q) };
  if (gen) imgCache.set(q.toLowerCase(), result);
  return result;
}

export function findImgTag(text) {
  const m = /\[\[?\s*IMG\s*:\s*([^\]\n]+?)\s*\]?\]/i.exec(String(text || ""));
  return m ? m[1].trim() : null;
}

export function findWebTag(text) {
  const m = /\[\[?\s*WEB\s*:\s*(https?:\/\/[^\]\s]+)\s*\]?\]/i.exec(String(text || ""));
  return m ? m[1].trim() : null;
}

/** Entra a una página pública y trae su texto legible (lector r.jina.ai, sin llave). */
export async function fetchPage(url, signal = null) {
  const u = String(url || "").trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false, text: "URL no válida.", source: "" };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  const onA = () => ctrl.abort();
  if (signal) signal.addEventListener("abort", onA, { once: true });
  try {
    const res = await fetch("https://r.jina.ai/" + u, { signal: ctrl.signal, headers: { accept: "text/plain" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const text = (await res.text()).replace(/\n{3,}/g, "\n\n").trim().slice(0, 6000);
    if (!text) return { ok: false, text: "La página no devolvió texto.", source: u };
    return { ok: true, text, source: u };
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error("Cancelado por el usuario"), { name: "AbortError" });
    return { ok: false, text: "No pude entrar a esa página (" + (e.message || e) + "). Puede bloquear lectores o pedir login.", source: u };
  } finally {
    clearTimeout(t);
    if (signal) signal.removeEventListener("abort", onA);
  }
}

/* ============ 🕷️ Recolector + Compactador + Archivista (web libre, sin filtros) ============ */
const ARCHIVO_KEY = "sala-ia-archivo-v1";
const STOP_REC = new Set("el la los las un una unos unas de del al a ante bajo cabe con contra desde en entre hacia hasta mediante para por según sin sobre tras y o u e ni que es son se su sus lo le les me te nos mi tu como más mas pero si no ya muy también tambien este esta estos estas ese esa eso esto aquel aquella fue ser han ha he hay era eran está estan están the of and to in is are for on with as by at from an be this that it or".split(" "));

export function compactarTexto(text, maxWords = 1500) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const words = clean.split(" ");
  if (words.length <= maxWords) return clean;
  const freq = {};
  for (const w of words) {
    const k = w.toLowerCase().replace(/[^a-záéíóúñü0-9]/gi, "");
    if (k.length > 3 && !STOP_REC.has(k)) freq[k] = (freq[k] || 0) + 1;
  }
  const sentences = clean.match(/[^.!?]+[.!?]+/g) || [clean];
  const scored = sentences.map((s, i) => {
    let score = 0;
    for (const w of s.toLowerCase().split(/\W+/)) if (freq[w]) score += freq[w];
    return { s: s.trim(), i, score: score / Math.max(1, s.split(" ").length) };
  });
  const picked = [];
  let count = 0;
  for (const x of [...scored].sort((a, b) => b.score - a.score)) {
    const n = x.s.split(" ").length;
    if (count + n > maxWords) continue;
    picked.push(x); count += n;
    if (count >= maxWords) break;
  }
  return picked.sort((a, b) => a.i - b.i).map((x) => x.s).join(" ");
}

export function tipoDeUrl(u) {
  if (/github\.com\/[^/]+\/[^/]+/.test(u)) return "github";
  if (/youtube\.com|youtu\.be/.test(u)) return "video-youtube";
  if (/tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|threads\.net/.test(u)) return "red-social";
  if (/\.(mp4|webm|mov)(\?|$)/i.test(u)) return "video";
  if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(u)) return "imagen";
  return "pagina";
}

async function recolectarGithub(u, signal) {
  const m = /github\.com\/([^/]+)\/([^/#?]+)/.exec(u);
  if (!m) return null;
  const repo = m[1] + "/" + m[2].replace(/\.git$/, "");
  const parts = ["REPO DE GITHUB: " + repo];
  try {
    const info = await (await fetch("https://api.github.com/repos/" + repo, { signal })).json();
    if (info.description) parts.push("Descripción: " + info.description);
    if (info.language) parts.push("Lenguaje principal: " + info.language + " · ⭐ " + (info.stargazers_count || 0) + " · rama: " + (info.default_branch || "main"));
    const tree = await (await fetch("https://api.github.com/repos/" + repo + "/git/trees/" + (info.default_branch || "main") + "?recursive=1", { signal })).json();
    const files = (tree.tree || []).filter((t) => t.type === "blob").map((t) => t.path).slice(0, 120);
    if (files.length) parts.push("Archivos del repo:\n" + files.join("\n"));
  } catch (e) { if (signal?.aborted) throw e; }
  try {
    const readme = await (await fetch("https://raw.githubusercontent.com/" + repo + "/HEAD/README.md", { signal })).text();
    if (readme && !/404/.test(readme.slice(0, 20))) parts.push("README:\n" + readme.slice(0, 12000));
  } catch (e) { if (signal?.aborted) throw e; }
  return parts.length > 1 ? { ok: true, text: parts.join("\n\n"), title: repo, via: "github", tipo: "github" } : null;
}

export async function recolectarUrl(url, signal = null) {
  const u = String(url || "").trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false, text: "", title: "", error: "URL no válida" };
  const tipo = tipoDeUrl(u);
  if (tipo === "github") { const g = await recolectarGithub(u, signal); if (g) return g; }
  if (tipo === "imagen") return { ok: true, text: "IMAGEN directa: " + u + "\nAnaliza la imagen adjunta en la sala: qué se ve, qué programa o idea muestra, cómo está hecho y qué se puede aprender/aplicar.", title: u, via: "imagen", tipo, image: u };
  if (tipo === "video") return { ok: true, text: "VIDEO directo: " + u + "\nNo se puede ver el video completo sin gastar mucho; analiza por el nombre, la página que lo contiene y pide a Alfredo capturas clave si hace falta el detalle cuadro por cuadro.", title: u, via: "video", tipo };
  // fetch directo + DOMParser: texto útil + metadatos (video, redes, imágenes)
  try {
    const res = await fetch(u, { signal });
    if (res.ok) {
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      const meta = (sel) => doc.querySelector(sel)?.getAttribute("content")?.trim() || "";
      const title = meta('meta[property="og:title"]') || (doc.querySelector("title")?.textContent || "").trim();
      const desc = meta('meta[property="og:description"]') || meta('meta[name="description"]');
      const ogImage = meta('meta[property="og:image"]');
      const ogVideo = meta('meta[property="og:video"]') || meta('meta[property="og:video:url"]');
      doc.querySelectorAll("script,style,nav,header,footer,aside,form,iframe,noscript").forEach((el) => el.remove());
      const parts = [...doc.querySelectorAll("h1,h2,h3,p,li,figcaption,blockquote")].map((el) => el.textContent.replace(/\s+/g, " ").trim()).filter((t) => t.length > 30);
      const alts = [...doc.querySelectorAll("img[alt]")].map((el) => el.getAttribute("alt").trim()).filter((t) => t.length > 15).slice(0, 20);
      const head = ["TIPO: " + tipo, title && "Título: " + title, desc && "Descripción: " + desc, ogVideo && "Video: " + ogVideo, alts.length && "Imágenes (alt): " + alts.join(" | ")].filter(Boolean).join("\n");
      const text = head + "\n\n" + [...new Set(parts)].join("\n");
      if (text.length > 200) return { ok: true, text, title, via: "directo", tipo, image: ogImage || "" };
    }
  } catch (e) { if (signal?.aborted) throw e; }
  const page = await fetchPage(u, signal);
  if (page.ok) return { ok: true, text: "TIPO: " + tipo + "\n\n" + page.text, title: u, via: "lector", tipo };
  return { ok: false, text: "", title: "", error: page.text || "No se pudo recolectar" };
}

export function archivoGuardar(entry) {
  try {
    const all = JSON.parse(localStorage.getItem(ARCHIVO_KEY) || "[]");
    all.unshift({ ...entry, at: Date.now() });
    localStorage.setItem(ARCHIVO_KEY, JSON.stringify(all.slice(0, 60)));
  } catch { /* archivo lleno: no rompe la sala */ }
}
export function archivoBuscar(query, limit = 2) {
  try {
    const all = JSON.parse(localStorage.getItem(ARCHIVO_KEY) || "[]");
    const keys = String(query || "").toLowerCase().split(/\W+/).filter((w) => w.length > 3 && !STOP_REC.has(w));
    if (!keys.length) return [];
    return all.map((e) => {
      const hay = ((e.title || "") + " " + (e.tags || []).join(" ") + " " + (e.text || "")).toLowerCase();
      return { e, score: keys.filter((k) => hay.includes(k)).length };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.e);
  } catch { return []; }
}
export function archivoListar() {
  try { return JSON.parse(localStorage.getItem(ARCHIVO_KEY) || "[]"); } catch { return []; }
}
