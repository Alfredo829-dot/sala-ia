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
  return norm(q).split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d{4}$/.test(w));
}

async function wikiSearch(query, lang, signal) {
  const sUrl =
    `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}` +
    `&srlimit=6&format=json&origin=*`;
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
        if (titleWords.includes(k)) { score += 3; hit = true; }
        else if (nt.includes(k)) { score += 2; hit = true; }
        if (ex.includes(k)) { score += 1; hit = true; }
        if (hit) matched++;
      }
      // Premia las páginas que cubren más palabras de la consulta (ej. "población" + "México")
      if (kws.length > 1) score += matched * matched * 1.5;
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
      if (pages.length) {
        result = {
          ok: true,
          text: pages.map((p) => `• ${p.title}: ${p.extract}`).join("\n").slice(0, 1800),
          source: `Wikipedia (${lang})`,
          sources: pages.map((p) => p.url)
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

const TAG_RE = /\[\[?\s*(BUSCAR|CALC|NOTA|VOTO)\s*:\s*([^\]\n]+?)\s*\]?\]/gi;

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

/** Aplica CALC / NOTA / VOTO y devuelve { text, tools } listo para mostrar. */
export function applyLocalTools(room, speaker, text, enabled = true) {
  const { clean, tags } = extractTags(text);
  const tools = [];
  if (!enabled) return { text: clean, tools };
  room.board = Array.isArray(room.board) ? room.board : [];
  room.votes = Array.isArray(room.votes) ? room.votes : [];
  let calcCount = 0;
  for (const tag of tags) {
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
      // un voto por agente: el nuevo reemplaza al anterior
      room.votes = room.votes.filter((v) => v.agentId !== speaker.id);
      room.votes.push({ agentId: speaker.id, by: speaker.name, emoji: speaker.emoji, color: speaker.color, option, at: Date.now() });
      tools.push({ type: "voto", label: `🗳️ Votó: ${option}` });
    }
  }
  return { text: clean, tools };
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
  return (room.board?.length || 0) + (room.votes?.length || 0);
}

export function pizarraSummaryText(room) {
  const lines = [`📝 Pizarra — ${room.name}`, `Tema: ${room.topic || "(sin tema)"}`, ""];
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
  if (!tally.length && !(room.board || []).length) lines.push("(La pizarra está vacía)");
  return lines.join("\n");
}
