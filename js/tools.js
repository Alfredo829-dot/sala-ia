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

const STOP = new Set("el la los las de del un una unos unas y o en por para con que qué cual cuál como cómo es son al a su sus se lo mi tu the of and to in on for a an is".split(" "));
function norm(w) {
  return String(w || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9ñ ]/g, " ");
}
function keywords(q) {
  return norm(q).split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d{4}$/.test(w) && !GENERIC.has(w));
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
  for (const c of caps) if (!STOP.has(norm(c)) && !GENERIC.has(norm(c))) out.push(c);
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
      const extra = titleWords.filter((w) => w.length > 2 && !STOP.has(w) && !kwAll.some((k) => w.includes(k) || k.includes(w))).length;
      score -= extra * 1.2;
      score -= h.index * 0.1;
      return { title: h.title, extract, score, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, "_"))}` };
    })
    .filter((p) => p.extract)
    .sort((a, b) => b.score - a.score);
}

const searchCache = new Map();

export async function webSearch(query, signal = null) {
  const q = String(query || "").trim().slice(0, 200);
  if (!q) return { ok: false, text: "Consulta vacía", source: "" };
  if (searchCache.has(q.toLowerCase())) return searchCache.get(q.toLowerCase());
  let result = null;
  try {
    const ai = await aiWebSearch(q, signal);
    if (ai && ai.text) {
      result = { ok: true, text: ai.text.slice(0, 1600), source: ai.source, sources: ai.sources || [] };
    }
  } catch (e) {
    if (e?.name === "AbortError") throw e;
  }
  if (!result) {
    try {
      let pages = await wikiSearch(q, "es", signal);
      let lang = "es";
      if (!pages.length) {
        pages = await wikiSearch(q, "en", signal);
        lang = "en";
      }
      const guessed = await guessPages(q, lang, signal);
      if (guessed.length) {
        const seen = new Set(guessed.map((g) => g.title));
        pages = [...guessed, ...pages.filter((pg) => !seen.has(pg.title))];
      }
      if (pages.length) {
        result = {
          ok: true,
          text: pages.slice(0, 3).map((p) => `• ${p.title}: ${p.extract}`).join("\n").slice(0, 1800),
          source: `Wikipedia (${lang})`,
          sources: pages.slice(0, 3).map((p) => p.url)
        };
      }
    } catch (e) {
      if (e?.name === "AbortError") throw e;
    }
  }
  if (!result) result = { ok: false, text: "No se encontraron resultados.", source: "", sources: [] };
  searchCache.set(q.toLowerCase(), result);
  return result;
}

/* ---------------- Etiquetas de herramientas en las respuestas ---------------- */

const TAG_RE = /\[\[?\s*(BUSCAR|CALC|NOTA|VOTO|TAREA|HECHO)\s*:\s*([^\]\n]+?)\s*\]?\]/gi;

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
