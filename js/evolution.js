// Sala IA v4.0 — Evolution X (Ω): enrutador cognitivo automático de 7 niveles y subsistemas.
// Todas las métricas, memorias y registros salen de turnos y llamadas REALES guardadas en localStorage. Nada sembrado.

const EVO_KEY = "sala_ia_evolution_v1";

export const LEVELS = {
  1: { short: "Respuesta directa", full: "Respuesta directa" },
  2: { short: "Razonamiento", full: "Análisis y razonamiento" },
  3: { short: "Colaboración", full: "Colaboración de agentes" },
  4: { short: "Investigación", full: "Investigación y verificación" },
  5: { short: "Experimentación", full: "Resolución experimental" },
  6: { short: "Razonamiento profundo", full: "Investigación profunda con múltiples estrategias" },
  7: { short: "Meta-evolución", full: "Exploración de nuevas arquitecturas cognitivas" }
};

const LEVEL_INSTRUCTIONS = {
  1: "NIVEL COGNITIVO N1 · RESPUESTA DIRECTA: contesta corto, rápido y directo, como en una plática casual.",
  2: "NIVEL COGNITIVO N2 · ANÁLISIS Y RAZONAMIENTO: razona con orden, explica causas y consecuencias, sin perder naturalidad. Escribe corto: piensa a fondo pero responde breve.",
  3: "NIVEL COGNITIVO N3 · COLABORACIÓN DE AGENTES: retoma lo que dijeron tus compañeros, crúzalo con tu punto de vista y construye algo conjunto.",
  4: "NIVEL COGNITIVO N4 · INVESTIGACIÓN Y VERIFICACIÓN: verifica datos antes de afirmarlos; usa [[BUSCAR: ...]] para hechos o cifras y [[CALC: ...]] para cuentas, y señala afirmaciones dudosas.",
  5: "NIVEL COGNITIVO N5 · RESOLUCIÓN EXPERIMENTAL: plantea dos hipótesis o enfoques que compitan, compáralos con criterios concretos y di cuál resiste mejor y por qué.",
  6: "NIVEL COGNITIVO N6 · INVESTIGACIÓN PROFUNDA: combina estrategias (primeros principios, inversión: ¿qué haría fracasar esto?, casos extremos) y verifica los datos clave.",
  7: "NIVEL COGNITIVO N7 · META-EVOLUCIÓN: además de tu intervención, reflexiona sobre cómo trabaja esta sala y, si ves una mejora real en roles, forma de responder u orden de turnos, propónla al final con [[EVOL: propuesta concreta y breve]]."
};

function emptyState() {
  return {
    memories: [], errors: [], evals: [], models: {}, experiments: [], discoveries: [],
    proposals: [], versions: [], traces: [], applied: [], ops: {}, dna: [], genome: {}, graph: [],
    budget: { log: [], extraTotal: 0 }, current: null, turnCounter: 0, versionSeq: 0, latencyGuardMs: 12000
  };
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(EVO_KEY);
    if (!raw) return emptyState();
    const p = JSON.parse(raw);
    const e = emptyState();
    return { ...e, ...p, budget: { ...e.budget, ...(p.budget || {}) } };
  } catch {
    return emptyState();
  }
}

function save() {
  const trim = (arr, n) => (Array.isArray(arr) && arr.length > n ? arr.slice(-n) : arr || []);
  state.memories = trim(state.memories, 300);
  state.errors = trim(state.errors, 150);
  state.evals = trim(state.evals, 300);
  state.experiments = trim(state.experiments, 80);
  state.discoveries = trim(state.discoveries, 80);
  state.proposals = trim(state.proposals, 40);
  state.versions = trim(state.versions, 30);
  state.traces = trim(state.traces, 150);
  state.dna = trim(state.dna, 40);
  state.graph = trim(state.graph, 200);
  state.budget.log = trim(state.budget.log, 60);
  try {
    localStorage.setItem(EVO_KEY, JSON.stringify(state));
  } catch {
    state.traces = state.traces.slice(-40);
    state.memories = state.memories.slice(-100);
    try { localStorage.setItem(EVO_KEY, JSON.stringify(state)); } catch {}
  }
}

function eid(p) {
  return p + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

export function getEvolution() {
  return state;
}

/* ---------------- Palabras clave ---------------- */

const STOP = new Set("el la los las de del un una y o en por para con que qué como cómo es son al a su sus se lo mi tu the of and to hay más mas pero porque cuando donde muy ya le les nos si sí eso esta este esto ser fue han he ha era".split(" "));
function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function words(s) {
  return norm(s).split(/[^a-z0-9ñ]+/).filter((w) => w.length > 2 && !STOP.has(w));
}

/* ---------------- A. Enrutador automático de 7 niveles ---------------- */

function lastContent(room) {
  const msgs = room.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role !== "system") return msgs[i];
  return null;
}

export function routeLevel(room) {
  const topic = String(room.topic || "");
  const msgs = room.messages || [];
  const agentTurns = msgs.filter((m) => m.role === "agent").length;
  const lc = lastContent(room);
  const userText = lc && lc.role === "user" ? String(lc.text || "") : "";
  const ctx = norm(topic + " " + userText);
  const pending = (room.tasks || []).filter((t) => t.status !== "done").length;
  let level = 3;
  let reason = "Plática entre varios agentes: colaborar y construir sobre lo dicho.";

  if (room.mode === "analisis") { level = 2; reason = "Ambiente de análisis: razonamiento estructurado."; }
  else if (room.mode === "libre" && agentTurns < 2 && !userText) { level = 1; reason = "Plática libre que apenas empieza: respuesta directa."; }
  else if (room.mode === "debate" || room.mode === "teorias") { level = 3; reason = "Debate o teorías: colaboración y contraste entre agentes."; }
  else if (room.mode === "hybrid") { level = 3; reason = "Modo híbrido: varias mentes colaboran en una sola voz."; }

  if (lc && lc.role === "user" && lc.image) { level = Math.max(level, 2); reason = "Alfredo mandó una imagen: observar y analizar."; }
  if (/\?/.test(userText) && words(userText).length <= 6 && level < 2) { level = 1; reason = "Pregunta corta de Alfredo: respuesta directa."; }
  if (/por que|porque|explica|razon|causa|analiza|analisis/.test(ctx)) { level = Math.max(level, 2); reason = "Se pide explicar o analizar: razonamiento."; }
  if (/dato|datos|cifra|cuant|precio|estadistic|verdad|cierto|verifica|investiga|noticia|porcentaje|habitantes|202\d|fuente/.test(ctx)) {
    level = Math.max(level, 4); reason = "El tema o Alfredo piden datos o verificación.";
  }
  if (room.mode === "autonomous" || pending > 0) { level = Math.max(level, 4); reason = "Modo autónomo con tareas: investigar, ejecutar y verificar."; }
  if (/compara|comparar|opciones|alternativas|hipotesis|cual es mejor|pros y contras|experimento|escenario|versus| vs /.test(ctx)) {
    level = Math.max(level, 5); reason = "Hay opciones, hipótesis o escenarios que comparar: resolución experimental.";
  }
  if (room.mode === "autonomous" && pending > 0 && (room.deliverables || []).length > 0) {
    level = Math.max(level, 5); reason = "Tareas en curso con entregables: comparar y revisar enfoques.";
  }
  if (/a fondo|profund|estrategia|plan completo|desde cero|primeros principios|caso extremo|consecuencias|riesgos/.test(ctx)) {
    level = Math.max(level, 6); reason = "Se pide profundidad: múltiples estrategias y simulación de escenarios.";
  }
  const lowRecent = state.evals.slice(-3).filter((e) => e.score < 5).length;
  if (lowRecent >= 2 && level < 6 && level >= 2) { level += 1; reason += " Subió un nivel porque las últimas evaluaciones salieron bajas."; }
  if (agentTurns > 0 && agentTurns % 12 === 11) { level = 7; reason = "Revisión periódica (cada 12 intervenciones): explorar mejoras de la arquitectura de la sala."; }
  if (/mejora la sala|arquitectura|como trabajan los agentes|evolucion/.test(ctx)) { level = 7; reason = "Alfredo pidió revisar cómo trabaja la sala."; }

  const pressure = rateLimitPressure();
  let throttled = false;
  if (pressure >= 2 && level > 3) {
    level = 3; throttled = true;
    reason = "Bajó a N3 por protección de llaves: hubo " + pressure + " límites de uso (429) en los últimos 3 minutos.";
  }
  state.current = { level, reason, at: Date.now(), roomId: room.id, throttled, pressure };
  save();
  return state.current;
}

export function levelLabel(level) {
  const l = LEVELS[level] || LEVELS[3];
  return "⚡ N" + level + " · " + l.short;
}

/* ---------------- Presupuesto de cómputo ---------------- */

export function rateLimitPressure() {
  const since = Date.now() - 3 * 60_000;
  return state.errors.filter((e) => e.at >= since && /429/.test(e.kind)).length;
}

/** Cuántas llamadas EXTRA (mundos paralelos, crítico, apoyo) se permiten en este turno. */
export function extraCallBudget(level) {
  const p = rateLimitPressure();
  if (p >= 2) return 0;
  if (level <= 2) return 0;
  if (level <= 4) return p >= 1 ? 0 : 1;
  return p >= 1 ? 1 : 2;
}

export function logBudget(room, level, allowed, used, detail) {
  state.budget.log.push({ id: eid("bud"), at: Date.now(), roomId: room.id, level, allowed, used, detail: String(detail || "").slice(0, 160), pressure: rateLimitPressure() });
  state.budget.extraTotal += used;
  save();
}

/* ---------------- Selección automática de agentes ---------------- */

const ROLE_HINTS = {
  4: /investig|dato|cient|verific|analist|periodist|tecnic/,
  5: /critic|esceptic|revisor|cientific|analiz|logic|ingenier/,
  6: /estrateg|filosof|sabi|mentor|vision|profund|analiz/,
  7: /estrateg|mentor|lider|organiz|revisor|jefe/
};

function agentDesc(a) {
  return norm([a.name, a.title, a.stance, a.personality].filter(Boolean).join(" "));
}

function lastAgentId(room) {
  const msgs = room.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "agent") return msgs[i].agentId;
  return null;
}

function agentAvg(agentId) {
  const tr = state.traces.filter((t) => t.agentId === agentId);
  return tr.length ? tr.reduce((s, t) => s + (t.criticScore ?? t.score), 0) / tr.length : null;
}

export function chooseAgents(room, level, forcedId = null, fallback = null) {
  const act = (room.agents || []).filter((a) => !a.muted);
  if (!act.length) return null;
  if (forcedId) {
    const f = act.find((a) => a.id === forcedId);
    if (f) return { speaker: f, supporters: [], reason: "Alfredo le dio la palabra con 👆." };
  }
  const lc = lastContent(room);
  const ctxWords = new Set(words((room.topic || "") + " " + (lc ? lc.text || "" : "")));
  const lastId = lastAgentId(room);
  const hint = ROLE_HINTS[level];
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const scored = act.map((a, i) => {
    const desc = agentDesc(a);
    let s = 0;
    const why = [];
    let overlap = 0;
    for (const w of new Set(words(desc))) if (ctxWords.has(w)) overlap++;
    if (overlap) { s += overlap * 1.5; why.push("su perfil coincide con el tema"); }
    if (hint && hint.test(desc)) { s += 3; why.push("su rol encaja con N" + level); }
    if (room.mode === "autonomous") {
      const pend = (room.tasks || []).filter((t) => t.status !== "done");
      const hasDeliv = (room.deliverables || []).length > 0;
      if (pend.length && !hasDeliv && /ejecut|investig/.test(desc)) s += 2;
      if (hasDeliv && /revisor|qc|calidad/.test(desc)) s += 2.5;
    }
    const avg = agentAvg(a.id);
    if (avg != null) s += (avg - 6) * 0.4;
    if (lc && new RegExp("\\b" + esc(a.name) + "\\b", "i").test(lc.text || "") && lc.agentId !== a.id) { s += 3; why.push("lo mencionaron"); }
    let since = 0;
    for (let k = (room.messages || []).length - 1; k >= 0; k--) {
      if (room.messages[k].role === "agent" && room.messages[k].agentId === a.id) break;
      since++;
    }
    s += Math.min(since, 10) * 0.35;
    if (a.id === lastId && act.length > 1) s -= 6;
    return { a, s, why, i };
  }).sort((x, y) => y.s - x.s || x.i - y.i);

  let speaker = scored[0].a;
  let reason = scored[0].why.length ? scored[0].why.join(", ") : "mejor combinación de participación reciente y calidad";
  if (level <= 2 && fallback && act.some((a) => a.id === fallback.id)) {
    const fb = scored.find((x) => x.a.id === fallback.id);
    if (fb && scored[0].s - fb.s < 3) {
      speaker = fallback;
      reason = "orden natural de la sala (nivel ligero)";
    }
  }
  const supporters = [];
  if ((level === 3 || level === 5 || level === 6) && act.length > 1 && room.mode !== "hybrid") {
    const sup = scored.find((x) => x.a.id !== speaker.id && x.a.id !== lastId) || scored.find((x) => x.a.id !== speaker.id);
    if (sup) supporters.push(sup.a);
  }
  return { speaker, supporters, reason };
}

/* ---------------- Memoria ---------------- */

export function addMemory(kind, text, meta = {}) {
  const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (t.length < 4) return null;
  const n = norm(t);
  if (state.memories.some((m) => m.kind === kind && norm(m.text) === n)) return null;
  const item = { id: eid("mem"), kind, text: t, at: Date.now(), ...meta };
  state.memories.push(item);
  if (kind === "s") linkConcepts(t, meta.roomId);
  save();
  return item;
}

function relevantMemories(room, limit = 6) {
  const recentText = (room.messages || []).slice(-4).map((m) => m.text || "").join(" ") + " " + (room.topic || "");
  const q = new Set(words(recentText));
  return state.memories
    .filter((m) => !m.roomId || m.roomId === room.id || m.kind !== "e")
    .map((m) => {
      let score = 0;
      for (const w of words(m.text)) if (q.has(w)) score++;
      return { m, score: score + (Date.now() - m.at < 3600e3 ? 0.5 : 0) };
    })
    .filter((x) => x.score > 0 || x.m.kind === "p")
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.m);
}

function linkConcepts(text, roomId) {
  const ws = [...new Set(words(text))].filter((w) => w.length > 3).slice(0, 5);
  for (let i = 0; i < ws.length; i++) {
    for (let j = i + 1; j < ws.length; j++) {
      const [a, b] = [ws[i], ws[j]].sort();
      const ex = state.graph.find((g) => g.a === a && g.b === b);
      if (ex) { ex.weight++; ex.at = Date.now(); }
      else state.graph.push({ a, b, weight: 1, roomId, at: Date.now() });
    }
  }
}

/* ---------------- Prompt automático ---------------- */

export function evolutionPrompt(room, level, extra = "") {
  const lines = ["", LEVEL_INSTRUCTIONS[level] || LEVEL_INSTRUCTIONS[3]];
  lines.push("VOZ HUMANA: aunque el nivel sea alto, piensa a fondo por dentro pero escribe como una persona mexicana platicando: natural, breve, sin frases de bot ('como IA', 'excelente punto', 'en resumen', 'cabe destacar') ni listas.");
  if (level >= 2) lines.push("RESPUESTA VISIBLE CORTA: aunque razones a fondo, escribe tu intervención breve y directa (respeta el LARGO indicado), sin ensayos ni listas largas salvo dentro de un [[ENTREGABLE]].");
  if (extra) lines.push(extra);
  const applied = state.applied || [];
  if (applied.length) {
    lines.push("EVOLUCIONES APLICADAS (síguelas):");
    for (const a of applied.slice(-5)) lines.push("- " + a.text);
  }
  const dna = bestDna(level);
  if (dna) lines.push("ESTRATEGIA QUE MEJOR HA FUNCIONADO ANTES (ADN cognitivo, úsala si aplica): " + dna.strategy);
  const mems = relevantMemories(room);
  if (mems.length) {
    const names = { e: "episódica", s: "semántica", p: "procedimental" };
    lines.push("MEMORIA DE LA SALA (úsala si viene al caso, no la recites):");
    for (const m of mems) lines.push("- (" + (names[m.kind] || m.kind) + ") " + m.text);
  }
  const gw = genomeWarnings();
  if (gw) lines.push(gw);
  if (level >= 4) lines.push("Opcional, al final: [[MEM_S: dato o hecho aprendido]], [[MEM_P: método que funcionó]] o [[MEM_E: qué pasó o se decidió]].");
  return lines.join("\n");
}

const MEM_RE = /\[\[?\s*(MEM_E|MEM_S|MEM_P|EVOL)\s*:\s*([^\]\n]+?)\s*\]?\]/gi;

export function extractEvoTags(text) {
  const tags = [];
  const clean = String(text || "").replace(MEM_RE, (_, k, v) => {
    tags.push({ kind: k.toUpperCase(), arg: v.trim() });
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { clean, tags };
}

/* ---------------- Evaluación ---------------- */

export function heuristicEval(text, room, tools) {
  const t = String(text || "").trim();
  const w = words(t);
  const prev = (room.messages || []).filter((m) => m.role === "agent").slice(-4).map((m) => new Set(words(m.text)));
  let overlap = 0;
  for (const p of prev) {
    if (!w.length) continue;
    overlap = Math.max(overlap, w.filter((x) => p.has(x)).length / w.length);
  }
  const coherence = t.length < 15 ? 3 : /\(se quedó pensando/.test(t) ? 1 : t.length > 40 ? 8 : 6;
  const hasNumbers = /\d/.test(t);
  const usedTools = (tools || []).length > 0;
  const grounding = Math.min(10, 5 + (usedTools ? 3 : 0) + (hasNumbers ? 1 : 0) + (/wikipedia|segun|fuente/i.test(norm(t)) ? 1 : 0));
  const novelty = Math.max(1, Math.round(10 - overlap * 10));
  const score = Math.round(((coherence + grounding + novelty) / 3) * 10) / 10;
  return { coherence, grounding, novelty, score, method: "heurística local" };
}

export function recordCritic(traceId, parsed, criticModel) {
  const tr = state.traces.find((t) => t.id === traceId);
  const ev = { id: eid("ev"), at: Date.now(), traceId, agent: tr ? tr.agent : "", level: tr ? tr.level : 0, model: tr ? tr.model : "", ...parsed, method: "crítico independiente" + (criticModel ? " · " + criticModel : "") };
  state.evals.push(ev);
  if (tr) {
    tr.criticScore = parsed.score;
    if (tr.modelKey) addModelQuality(tr.modelKey, parsed.score);
    if (parsed.grounding != null && parsed.grounding < 4) genomeHit("afirmación poco fundamentada", tr.modelKey || tr.agent);
  }
  if (parsed.score < 5) logError("crítico: resultado débil", (tr ? tr.agent : "") + ": puntaje del crítico " + parsed.score, "Baja la calidad histórica del modelo y puede subir el nivel cognitivo");
  save();
  return ev;
}

export function parseCritic(text) {
  const t = String(text || "");
  const num = (k) => {
    const m = new RegExp(k + "\\s*[:=]\\s*(\\d+(?:\\.\\d+)?)", "i").exec(t);
    return m ? Math.max(0, Math.min(10, parseFloat(m[1]))) : null;
  };
  const c = num("coherencia"), g = num("fundamento"), n = num("novedad");
  if (c == null && g == null && n == null) return null;
  const vals = [c, g, n].filter((x) => x != null);
  return { coherence: c ?? 5, grounding: g ?? 5, novelty: n ?? 5, score: Math.round((vals.reduce((s, x) => s + x, 0) / vals.length) * 10) / 10 };
}

/* ---------------- Errores y genoma ---------------- */

function genomeKey(kind, message) {
  const m = norm(kind + " " + message);
  if (/429|limite de uso|rate limit/.test(m)) return "429 límite de uso";
  if (/404|not found|no longer/.test(m)) return "modelo no disponible (404)";
  if (/timeout|tiempo de espera/.test(m)) return "tiempo de espera agotado";
  if (/vacia|empty|204|bloqueada/.test(m)) return "respuesta vacía o bloqueada";
  if (/401|403|invalid|api key/.test(m)) return "llave inválida o sin permiso";
  return kind || "otro";
}

function genomeHit(pattern, who) {
  const g = state.genome[pattern] || { pattern, count: 0, who: {}, firstAt: Date.now() };
  g.count++;
  g.lastAt = Date.now();
  if (who) g.who[who] = (g.who[who] || 0) + 1;
  state.genome[pattern] = g;
}

export function logError(kind, message, correction, extra = {}) {
  state.errors.push({ id: eid("err"), at: Date.now(), kind, message: String(message || "").slice(0, 240), correction: String(correction || "").slice(0, 200), ...extra });
  genomeHit(genomeKey(kind, message), extra.model);
  save();
}

function genomeWarnings() {
  const bad = Object.values(state.genome).filter((g) => g.pattern === "afirmación poco fundamentada" && g.count >= 2);
  return bad.length ? "CUIDADO: antes hubo afirmaciones poco fundamentadas; si das un dato, verifícalo o acláralo." : "";
}

export function genomeList() {
  return Object.values(state.genome).sort((a, b) => b.count - a.count);
}

/* ---------------- Modelos: telemetría y selección por calidad ---------------- */

const CAPABILITY = [
  [/gpt-oss-120b/, 3], [/qwen3/, 3], [/gemini-3\.6-flash$/, 3], [/gemini-3\.5-flash$/, 3], [/llama-3\.3-70b/, 3],
  [/gpt-oss-20b/, 1], [/flash-lite/, 1], [/8b|instant/, 1]
];
export function capabilityOf(model) {
  const m = String(model || "");
  for (const [re, c] of CAPABILITY) if (re.test(m)) return c;
  return 2;
}
export const CAP_LABEL = { 1: "ligero", 2: "medio", 3: "alto" };

let ctxLevel = 3;
export function setModelContext(level) { ctxLevel = Number(level) || 3; }
export function getModelContext() { return ctxLevel; }

export function recordModelCall({ provider, model, keyLabel, ok, latencyMs, status, error, inChars = 0, outChars = 0 }) {
  const key = provider + " · " + model;
  const m = state.models[key] || { provider, model, calls: 0, ok: 0, fail: 0, latencySum: 0, inTok: 0, outTok: 0, qSum: 0, qN: 0, lastAt: 0 };
  m.calls++;
  if (ok) {
    m.ok++;
    m.latencySum += Number(latencyMs) || 0;
    m.inTok += Math.ceil(inChars / 4);
    m.outTok += Math.ceil(outChars / 4);
  } else m.fail++;
  m.lastAt = Date.now();
  state.models[key] = m;
  if (!ok) {
    const msg = String(error || "");
    const kind = status === 429 ? "429 límite de uso" : status === 404 ? "404 modelo no encontrado" : /tiempo|timeout/i.test(msg) ? "timeout" : status === 204 ? "respuesta vacía" : "error " + (status || "");
    const modelGone = isModelErrText(status, msg);
    logError(kind, keyLabel + " (" + model + "): " + msg, modelGone ? "Probó el siguiente modelo" : "Cambió a la siguiente llave/proveedor de la rotación", { model: key });
    return;
  }
  save();
}
function isModelErrText(status, msg) {
  return status === 404 || /no longer available|not found|does not exist|decommissioned/i.test(msg);
}

function addModelQuality(key, score) {
  const m = state.models[key];
  if (!m) return;
  m.qSum = (m.qSum || 0) + Number(score || 0);
  m.qN = (m.qN || 0) + 1;
}

/** Puntaje compuesto: capacidad para el nivel + calidad histórica + éxito real + latencia. Nunca solo velocidad. */
export function modelComposite(provider, model, level = ctxLevel) {
  const cap = capabilityOf(model);
  const m = state.models[provider + " · " + model];
  const success = m && m.calls ? (m.ok + 1) / (m.calls + 2) : 0.75;
  const quality = m && m.qN ? m.qSum / m.qN / 10 : 0.65;
  const lat = m && m.ok ? m.latencySum / m.ok : 3000;
  const latencyScore = Math.max(0, 1 - Math.min(lat, 20000) / 20000);
  let capMatch;
  if (level <= 2) capMatch = cap === 1 ? 1 : cap === 2 ? 0.85 : 0.75;
  else if (level <= 4) capMatch = cap === 3 ? 1 : cap === 2 ? 0.8 : 0.55;
  else capMatch = cap === 3 ? 1 : cap === 2 ? 0.7 : 0.35;
  const w = level <= 2 ? { cap: 0.25, q: 0.3, s: 0.25, l: 0.2 } : { cap: 0.4, q: 0.3, s: 0.22, l: 0.08 };
  let score = w.cap * capMatch + w.q * quality + w.s * success + w.l * latencyScore;
  if (m && m.fail >= 3 && m.fail > m.ok) score -= 0.15;
  return Math.round(score * 1000) / 1000;
}

export function rankModels(provider, models, level = ctxLevel) {
  return [...models]
    .map((model, i) => ({ model, score: modelComposite(provider, model, level), i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.model);
}

export function modelTable(level = ctxLevel) {
  return Object.entries(state.models).map(([key, m]) => ({
    key, ...m,
    capability: capabilityOf(m.model),
    successRate: m.calls ? Math.round((m.ok / m.calls) * 100) : 0,
    avgLatency: m.ok ? Math.round(m.latencySum / m.ok) : null,
    avgQuality: m.qN ? Math.round((m.qSum / m.qN) * 10) / 10 : null,
    composite: modelComposite(m.provider, m.model, level)
  })).sort((a, b) => b.composite - a.composite);
}

const REF_PRICE = { groq: { in: 0.15, out: 0.6 }, gemini: { in: 0.1, out: 0.4 }, openrouter: { in: 0, out: 0 } };
export function costSummary() {
  const rows = Object.values(state.models);
  const calls = rows.reduce((s, m) => s + m.calls, 0);
  const ok = rows.reduce((s, m) => s + m.ok, 0);
  const latSum = rows.reduce((s, m) => s + m.latencySum, 0);
  const inTok = rows.reduce((s, m) => s + (m.inTok || 0), 0);
  const outTok = rows.reduce((s, m) => s + (m.outTok || 0), 0);
  const ref = rows.reduce((s, m) => {
    const p = REF_PRICE[m.provider] || { in: 0, out: 0 };
    return s + ((m.inTok || 0) * p.in + (m.outTok || 0) * p.out) / 1e6;
  }, 0);
  const slow = state.traces.filter((t) => t.latencyMs && t.latencyMs > state.latencyGuardMs).length;
  return { calls, ok, avgLatency: ok ? Math.round(latSum / ok) : null, inTok, outTok, ref, slow, guard: state.latencyGuardMs, extra: state.budget.extraTotal, pressure: rateLimitPressure() };
}

/* ---------------- Conciencia operativa ---------------- */

function opsOf(roomId) {
  const o = state.ops[roomId] || { known: [], unknown: [], verified: [], contradictions: [], needsHelp: [] };
  state.ops[roomId] = o;
  return o;
}
function pushUniq(arr, text, max = 20) {
  const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!t) return;
  const i = arr.findIndex((x) => norm(x.text) === norm(t));
  if (i >= 0) arr.splice(i, 1);
  arr.push({ text: t, at: Date.now() });
  if (arr.length > max) arr.splice(0, arr.length - max);
}
export function getOps(roomId) { return opsOf(roomId); }

function updateOps(room, msg, ev, level) {
  const o = opsOf(room.id);
  const tools = msg.tools || [];
  for (const t of tools) {
    if (t.type === "buscar") {
      if (t.detail && t.detail !== "Sin resultados") {
        pushUniq(o.verified, "\"" + t.query + "\": " + String(t.detail).slice(0, 160));
        o.unknown = o.unknown.filter((x) => !norm(x.text).includes(norm(t.query)));
      } else pushUniq(o.unknown, "Sin resultados para \"" + t.query + "\"");
    } else if (t.type === "calc" || t.type === "nota") pushUniq(o.known, t.label + (t.detail ? " — " + t.detail : ""));
  }
  for (const id of msg.deliverables || []) {
    const d = (room.deliverables || []).find((x) => x.id === id);
    if (d) pushUniq(o.known, "Entregable: " + d.title);
  }
  const txt = String(msg.text || "");
  if (/\b(no es cierto|te equivocas|falso|incorrecto|contradice|no es verdad|estás mal)\b/i.test(txt)) {
    const prev = (room.messages || []).filter((m) => m.role === "agent" && m.id !== msg.id).slice(-1)[0];
    pushUniq(o.contradictions, msg.name + " contradijo" + (prev ? " a " + prev.name : "") + ": " + txt.slice(0, 140));
  }
  if (/\b(no s[eé]|no estoy segur|habr[ií]a que verificar|falta(n)? datos?)\b/i.test(txt)) pushUniq(o.unknown, msg.name + ": " + txt.slice(0, 140));
  if (ev && ev.score < 5) pushUniq(o.needsHelp, "Turno débil de " + msg.name + " (puntaje " + ev.score + ")");
  if (level >= 4 && !tools.some((t) => t.type === "buscar") && /\d{2,}/.test(txt) && ev && ev.grounding < 6) pushUniq(o.needsHelp, "Cifras sin verificar de " + msg.name);
  for (const t of (room.tasks || []).filter((x) => x.status === "done")) pushUniq(o.verified, "Tarea #" + t.n + " hecha: " + t.text);
  save();
}

export function noteTurnError(room, speakerName, message) {
  pushUniq(opsOf(room.id).needsHelp, (speakerName || "Agente") + " no pudo responder: " + String(message || "").slice(0, 120));
  logError("turno fallido", (speakerName || "") + ": " + message, "Se reintenta con la rotación de llaves");
}

/* ---------------- Registro después de cada turno ---------------- */

export function recordTurn(room, msg, decision, extraInfo = {}) {
  state.turnCounter++;
  const level = decision.level;
  const latMatch = /·\s*([\d.]+)s/.exec(msg.badge || "");
  const latencyMs = latMatch ? Math.round(parseFloat(latMatch[1]) * 1000) : null;
  const tools = msg.tools || [];
  const ev = heuristicEval(msg.text, room, tools);
  const modelKey = msg.provider && msg.model ? msg.provider + " · " + msg.model : "";
  const trace = {
    id: eid("tr"), at: Date.now(), roomId: room.id, agent: msg.name, agentId: msg.agentId,
    level, reason: decision.reason, agentReason: decision.agentReason || "", supporters: extraInfo.supporters || [],
    tools: tools.map((t) => t.label), score: ev.score, latencyMs, model: msg.model || "", modelKey, keyLabel: msg.keyLabel || "", msgId: msg.id,
    extraCalls: extraInfo.extraCalls || 0
  };
  state.traces.push(trace);
  state.evals.push({ id: eid("ev"), at: Date.now(), traceId: trace.id, agent: msg.name, level, model: msg.model || "", ...ev });
  if (modelKey) addModelQuality(modelKey, ev.score);

  if (ev.score < 4.5) logError("evaluación baja", msg.name + ": puntaje " + ev.score + " (coherencia " + ev.coherence + ", novedad " + ev.novelty + ")", "Se registró; puede subir el nivel cognitivo en los siguientes turnos");
  if (latencyMs && latencyMs > state.latencyGuardMs) logError("latencia alta", msg.name + ": " + (latencyMs / 1000).toFixed(1) + "s (límite " + state.latencyGuardMs / 1000 + "s)", "El puntaje compuesto baja un poco a los modelos lentos sin sacrificar calidad");

  addMemory("e", "Turno " + state.turnCounter + " · " + msg.name + " (N" + level + "): " + String(msg.text || "").slice(0, 170), { roomId: room.id, by: msg.name });
  for (const t of tools) {
    if (t.type === "buscar" && t.detail && t.detail !== "Sin resultados") addMemory("s", "Búsqueda \"" + t.query + "\": " + String(t.detail).slice(0, 220), { roomId: room.id, by: msg.name });
    if (t.type === "nota" && t.detail) addMemory("s", t.detail, { roomId: room.id, by: msg.name });
    if (t.type === "calc") addMemory("p", "Para cuentas exactas usar la calculadora: " + t.label, { roomId: room.id, by: msg.name });
  }
  for (const tg of extraInfo.tags || []) {
    if (tg.kind === "MEM_E") addMemory("e", tg.arg, { roomId: room.id, by: msg.name });
    if (tg.kind === "MEM_S") addMemory("s", tg.arg, { roomId: room.id, by: msg.name });
    if (tg.kind === "MEM_P") addMemory("p", tg.arg, { roomId: room.id, by: msg.name });
    if (tg.kind === "EVOL") addProposal(tg.arg, msg.name, room.id);
  }
  if (level >= 2 && ev.score >= 7.5) addMemory("p", "En N" + level + " funcionó bien: " + msg.name + " con " + (msg.model || "modelo") + " (puntaje " + ev.score + ")", { roomId: room.id, by: "Evolution X" });

  if (level >= 5 && !extraInfo.parallel) {
    addExperiment(room, { level, strategy: level === 5 ? "Hipótesis en competencia" : level === 6 ? "Primeros principios + inversión + casos extremos" : "Meta-reflexión de arquitectura", agent: msg.name, model: msg.model || "", latencyMs, score: ev.score, outcome: msg.text, status: "completado" });
  }
  if (extraInfo.parallel) {
    addExperiment(room, { level, ...extraInfo.parallel, agent: msg.name, model: msg.model || "", score: ev.score, status: "completado" });
  }

  if (ev.score >= 7.5) {
    const strat = LEVEL_INSTRUCTIONS[level].split(":")[0].replace("NIVEL COGNITIVO ", "");
    const key = "N" + level + "|" + (msg.model || "");
    const d = state.dna.find((x) => x.key === key);
    if (d) { d.wins++; d.avg = Math.round(((d.avg * (d.wins - 1) + ev.score) / d.wins) * 10) / 10; d.at = Date.now(); }
    else state.dna.push({ id: eid("dna"), key, level, model: msg.model || "", strategy: strat + (extraInfo.parallel ? " + mundos paralelos" : ""), wins: 1, avg: ev.score, at: Date.now() });
  }
  updateOps(room, msg, ev, level);
  save();
  return { trace, ev };
}

export function addExperiment(room, e) {
  const exp = {
    id: eid("exp"), at: Date.now(), roomId: room.id, level: e.level, hypothesis: String(e.hypothesis || room.topic || "").slice(0, 160),
    strategy: e.strategy || "", worlds: e.worlds || [], winner: e.winner || "", agent: e.agent || "", model: e.model || "",
    latencyMs: e.latencyMs || null, score: e.score ?? null, outcome: String(e.outcome || "").replace(/\s+/g, " ").slice(0, 240), status: e.status || "completado"
  };
  state.experiments.push(exp);
  const best = Math.max(0, ...state.evals.slice(0, -1).map((x) => x.score));
  if (exp.score != null && exp.score >= 8 && exp.score >= best) {
    state.discoveries.push({ id: eid("disc"), at: Date.now(), text: "N" + exp.level + " · " + exp.agent + " (" + exp.strategy + ") logró puntaje " + exp.score + (exp.winner ? " · ganó: " + exp.winner : "") + ": " + exp.outcome.slice(0, 140) });
  }
  save();
  return exp;
}

function bestDna(level) {
  const list = state.dna.filter((d) => d.level === level || Math.abs(d.level - level) === 1);
  if (!list.length) return null;
  return [...list].sort((a, b) => b.avg * Math.log2(b.wins + 1) - a.avg * Math.log2(a.wins + 1))[0];
}

export function recordUserIntervention(room, text, hasImage) {
  addMemory("e", "Alfredo intervino" + (hasImage ? " con una imagen" : "") + (text ? ": " + String(text).slice(0, 180) : ""), { roomId: room.id, by: "Alfredo" });
  if (text) pushUniq(opsOf(room.id).known, "Alfredo dijo: " + String(text).slice(0, 150));
  save();
}

/* ---------------- Propuestas de evolución ---------------- */

export function addProposal(text, by, roomId) {
  const t = String(text || "").trim().slice(0, 300);
  if (t.length < 6) return null;
  if (state.proposals.some((p) => norm(p.text) === norm(t) && p.status !== "discarded")) return null;
  const p = { id: eid("prop"), text: t, by: by || "", roomId, status: "pending", at: Date.now() };
  state.proposals.push(p);
  save();
  return p;
}

/* ---------------- Versionado y reversión ---------------- */

function roomSnapshot(room) {
  return {
    mode: room.mode, order: room.order, length: room.length, delay: room.delay,
    agents: JSON.parse(JSON.stringify(room.agents || [])),
    applied: JSON.parse(JSON.stringify(state.applied || []))
  };
}

function perfSnapshot() {
  const tr = state.traces.slice(-10);
  const lat = tr.filter((t) => t.latencyMs).map((t) => t.latencyMs);
  return {
    turns: state.traces.length,
    avgScore: tr.length ? Math.round((tr.reduce((s, t) => s + (t.criticScore ?? t.score), 0) / tr.length) * 10) / 10 : null,
    avgLatency: lat.length ? Math.round(lat.reduce((s, x) => s + x, 0) / lat.length) : null
  };
}

export function saveVersion(room, label) {
  state.versionSeq = (state.versionSeq || 0) + 1;
  const v = { id: eid("ver"), n: state.versionSeq, at: Date.now(), roomId: room.id, label: String(label || "Versión guardada").slice(0, 120), snapshot: roomSnapshot(room), perf: perfSnapshot(), reverted: false };
  state.versions.push(v);
  save();
  return v;
}

export function applyProposal(id, room) {
  const p = state.proposals.find((x) => x.id === id);
  if (!p || p.status !== "pending") return null;
  if (!state.versions.some((v) => v.roomId === room.id)) saveVersion(room, "Estado inicial");
  state.applied.push({ id: p.id, text: p.text, at: Date.now() });
  p.status = "applied";
  p.appliedAt = Date.now();
  const v = saveVersion(room, "Evolución aplicada: " + p.text.slice(0, 60));
  p.versionAfter = v.n;
  save();
  return p;
}

export function discardProposal(id) {
  const p = state.proposals.find((x) => x.id === id);
  if (p) { p.status = "discarded"; save(); }
}

export function revertToVersion(id, rooms) {
  const v = state.versions.find((x) => x.id === id);
  if (!v) return null;
  const room = rooms.find((r) => r.id === v.roomId);
  if (!room) return null;
  saveVersion(room, "Antes de revertir a v" + v.n);
  const s = v.snapshot;
  room.mode = s.mode; room.order = s.order; room.length = s.length; room.delay = s.delay;
  room.agents = JSON.parse(JSON.stringify(s.agents));
  state.applied = JSON.parse(JSON.stringify(s.applied || []));
  const appliedIds = new Set(state.applied.map((a) => a.id));
  for (const p of state.proposals) if (p.status === "applied" && !appliedIds.has(p.id)) p.status = "pending";
  v.reverted = true;
  save();
  return v;
}

export function architectureCompare() {
  return state.versions.map((v) => ({ n: v.n, label: v.label, at: v.at, mode: v.snapshot.mode, order: v.snapshot.order, agents: (v.snapshot.agents || []).length, applied: (v.snapshot.applied || []).length, perf: v.perf }));
}

export function agentStats(room) {
  return (room.agents || []).map((a) => {
    const tr = state.traces.filter((t) => t.agentId === a.id);
    const lat = tr.filter((t) => t.latencyMs).map((t) => t.latencyMs);
    return {
      ...a, turns: tr.length,
      avgScore: tr.length ? Math.round((tr.reduce((s, t) => s + (t.criticScore ?? t.score), 0) / tr.length) * 10) / 10 : null,
      avgLatency: lat.length ? Math.round(lat.reduce((s, x) => s + x, 0) / lat.length) : null,
      lastLevel: tr.length ? tr[tr.length - 1].level : null
    };
  });
}

/* ================= Evolution X Ω — sistemas modulares (todos automáticos) ================= */

function ensureOmega() {
  state.bench ||= [];
  state.lineups ||= [];
  state.mutations ||= [];
  state.agentEvo ||= {};
  state.systems ||= [];
}
ensureOmega();

function sysLog(room, level, names) {
  if (!names.length) return;
  state.systems.push({ at: Date.now(), roomId: room.id, level, systems: names });
  if (state.systems.length > 60) state.systems = state.systems.slice(-60);
}

/** Qué sistemas Ω se activan en este turno según nivel + presupuesto (sin botones). */
export function activeSystems(level, budget) {
  const s = ["Neural Architect", "Cognitive DNA", "Error Genome", "Agent Evolution", "Model Intelligence", "Knowledge Graph", "Memory Consolidation", "Self Benchmark", "Conciencia Operativa"];
  if (level >= 4) s.push("Reality Checker");
  if (level === 5) s.push("Hypothesis Engine");
  if (level >= 5 && level <= 6 && budget >= 1) s.push("Parallel Worlds");
  if (level >= 5) s.push("Strategic Simulator");
  if (level >= 6 && budget >= 1) s.push("Deep Think Loop");
  if (level >= 7 || isStagnant()) s.push("Creative Mutation");
  if (level >= 7) s.push("Meta Architect");
  return s;
}

/* 14. Self Benchmark: promedio móvil y detección de regresiones */
export function isStagnant() {
  const last = state.evals.filter((e) => e.method === "heurística local").slice(-3);
  if (last.length < 3) return false;
  return last.every((e) => e.novelty <= 4);
}
function updateBenchmark(room, score) {
  const prev = state.bench.length ? state.bench[state.bench.length - 1].rolling : null;
  const recent = state.traces.slice(-5).map((t) => t.criticScore ?? t.score);
  const rolling = recent.length ? Math.round((recent.reduce((s, x) => s + x, 0) / recent.length) * 10) / 10 : score;
  const regression = prev != null && state.bench.length >= 4 && rolling < prev - 1.2;
  state.bench.push({ at: Date.now(), roomId: room.id, score, rolling, regression });
  if (state.bench.length > 120) state.bench = state.bench.slice(-120);
  if (regression) logError("regresión de rendimiento", "Promedio móvil bajó de " + prev + " a " + rolling, "Se priorizan estrategias del ADN cognitivo y modelos con mejor calidad histórica");
  return { rolling, regression };
}
export function benchmarkSummary() {
  const b = state.bench;
  if (!b.length) return null;
  return { rolling: b[b.length - 1].rolling, regressions: b.filter((x) => x.regression).length, points: b.length, history: b.slice(-12).map((x) => x.rolling) };
}

/* 7. Memory Consolidation: episodios -> semántica/procedimental reutilizable */
function consolidateMemory(room) {
  const eps = state.memories.filter((m) => m.kind === "e" && m.roomId === room.id && !m.consolidated);
  if (eps.length < 6) return 0;
  const freq = {};
  for (const e of eps) for (const w of new Set(words(e.text))) freq[w] = (freq[w] || 0) + 1;
  const top = Object.entries(freq).filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  let added = 0;
  if (top.length >= 2) {
    const txt = "Tema recurrente en " + eps.length + " turnos: " + top.join(", ");
    if (addMemory("s", txt, { roomId: room.id, by: "Consolidación", consolidatedFrom: eps.length })) { added++; linkPair(top[0], top[1], room.id); }
  }
  const good = state.traces.filter((t) => t.roomId === room.id).slice(-6);
  if (good.length >= 4) {
    const avg = good.reduce((s, t) => s + (t.criticScore ?? t.score), 0) / good.length;
    const lv = {};
    for (const t of good) lv[t.level] = (lv[t.level] || 0) + 1;
    const best = Object.entries(lv).sort((a, b) => b[1] - a[1])[0];
    if (best && avg >= 6.5 && addMemory("p", "En esta sala el nivel N" + best[0] + " ha dado buen resultado (promedio " + (Math.round(avg * 10) / 10) + ")", { roomId: room.id, by: "Consolidación" })) added++;
  }
  for (const e of eps) e.consolidated = true;
  save();
  return added;
}

/* 12. Knowledge Graph */
function linkPair(a, b, roomId) {
  if (!a || !b || a === b) return;
  const [x, y] = [a, b].sort();
  const ex = state.graph.find((g) => g.a === x && g.b === y);
  if (ex) { ex.weight++; ex.at = Date.now(); }
  else state.graph.push({ a: x, b: y, weight: 1, roomId, at: Date.now() });
}
function graphFromTurn(room, msg) {
  const tw = [...new Set(words(room.topic || ""))].filter((w) => w.length > 3).slice(0, 2);
  const mw = [...new Set(words(msg.text || ""))].filter((w) => w.length > 4 && !tw.includes(w)).slice(0, 3);
  for (const t of tw) for (const m of mw) linkPair(t, m, room.id);
}

/* 9. Agent Evolution: cooperación y calidad por agente */
function updateAgentEvolution(room, msg, score, supporters) {
  const a = state.agentEvo[msg.agentId] || { name: msg.name, turns: 0, scoreSum: 0, coop: 0 };
  a.name = msg.name; a.turns++; a.scoreSum += score;
  const prev = (room.messages || []).filter((m) => m.role === "agent" && m.id !== msg.id).slice(-1)[0];
  const pn = prev ? String(prev.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
  if (prev && new RegExp("\\b" + pn + "\\b", "i").test(msg.text || "")) a.coop++;
  if ((supporters || []).length) a.coop++;
  state.agentEvo[msg.agentId] = a;
}
export function agentEvolutionList(room) {
  return (room.agents || []).map((a) => {
    const e = state.agentEvo[a.id];
    return { id: a.id, name: a.name, emoji: a.emoji, muted: a.muted, turns: e ? e.turns : 0, avg: e && e.turns ? Math.round((e.scoreSum / e.turns) * 10) / 10 : null, coop: e ? e.coop : 0 };
  });
}

/* 1. Neural Architect: alineación recomendada para el problema */
export function recommendLineup(room, level) {
  const act = (room.agents || []).filter((a) => !a.muted);
  if (!act.length) return null;
  const tw = new Set(words(room.topic || ""));
  const hint = ROLE_HINTS[level];
  const ranked = act.map((a) => {
    const d = agentDesc(a);
    let s = 0;
    for (const w of new Set(words(d))) if (tw.has(w)) s += 1.5;
    if (hint && hint.test(d)) s += 2;
    const e = state.agentEvo[a.id];
    if (e && e.turns) s += (e.scoreSum / e.turns - 6) * 0.5 + Math.min(e.coop, 5) * 0.2;
    return { name: a.name, emoji: a.emoji, score: Math.round(s * 10) / 10 };
  }).sort((a, b) => b.score - a.score);
  const want = level >= 5 ? Math.min(3, ranked.length) : level >= 3 ? Math.min(2, ranked.length) : 1;
  const rec = { at: Date.now(), roomId: room.id, level, lineup: ranked.slice(0, want), all: ranked };
  const last = state.lineups[state.lineups.length - 1];
  if (!last || last.roomId !== room.id || last.level !== level || last.lineup.map((x) => x.name).join() !== rec.lineup.map((x) => x.name).join()) {
    state.lineups.push(rec);
    if (state.lineups.length > 30) state.lineups = state.lineups.slice(-30);
  }
  return rec;
}

function updateStopFlag(room, level) {
  const o = opsOf(room.id);
  o.shouldStopForLackOfEvidence = level >= 4 && o.unknown.length >= 3 && o.verified.length === 0;
}

/* Instrucciones Ω por nivel (se inyectan al prompt; sin llamadas extra salvo presupuesto) */
export function omegaPrompt(room, level, budget) {
  const lines = [];
  if (level >= 4) lines.push("REALITY CHECKER: si afirmas un dato, cifra o hecho verificable y no lo tienes confirmado, verifícalo con [[BUSCAR: ...]] o [[CALC: ...]]; si no se puede verificar, dilo claramente.");
  if (level === 5) lines.push("HYPOTHESIS ENGINE: formula 2 hipótesis que compitan, da la mejor evidencia a favor y en contra de cada una y quédate con la más fuerte.");
  if (level >= 5) lines.push("STRATEGIC SIMULATOR: antes de recomendar, compara escenarios (probable, mejor, peor), riesgos, pros/contras y consecuencias.");
  if (isStagnant()) lines.push("CREATIVE MUTATION: la conversación se está estancando y repitiendo; cambia de ángulo con una idea, analogía o pregunta nueva.");
  if (level >= 7) lines.push("META ARCHITECT: propón una versión mejorada de cómo trabaja la sala con [[EVOL: propuesta concreta]].");
  const o = opsOf(room.id);
  if (o.shouldStopForLackOfEvidence) lines.push("CONCIENCIA OPERATIVA: hay varias dudas sin verificar y nada verificado; no afirmes como hecho lo que no esté comprobado.");
  const lastBench = state.bench[state.bench.length - 1];
  if (lastBench && lastBench.regression) {
    const dna = bestDna(level);
    if (dna) lines.push("SELF BENCHMARK detectó una baja de rendimiento: vuelve a la estrategia que mejor funcionó (" + dna.strategy + ").");
  }
  const lu = state.lineups[state.lineups.length - 1];
  if (lu && lu.roomId === room.id && level >= 3 && lu.lineup.length > 1) lines.push("NEURAL ARCHITECT: alineación recomendada para este problema: " + lu.lineup.map((x) => x.name).join(", ") + ". Colabora con ellos.");
  void budget;
  return lines.join("\n");
}

/** Llamado al final de cada turno real: corre los sistemas Ω que correspondan. */
export function omegaAfterTurn(room, msg, decision, rec, extraInfo = {}) {
  ensureOmega();
  const level = decision.level;
  const score = rec.trace.criticScore ?? rec.ev.score;
  updateAgentEvolution(room, msg, score, extraInfo.supporters);
  graphFromTurn(room, msg);
  updateBenchmark(room, score);
  consolidateMemory(room);
  updateStopFlag(room, level);
  if ((level >= 7 || isStagnant()) && rec.ev.novelty <= 5) {
    state.mutations.push({ at: Date.now(), roomId: room.id, level, by: msg.name, text: "Se pidió cambiar de ángulo por estancamiento o meta-evolución." });
    if (state.mutations.length > 30) state.mutations = state.mutations.slice(-30);
  }
  sysLog(room, level, extraInfo.systems || activeSystems(level, 0));
  save();
}

export function omegaView(room) {
  ensureOmega();
  return {
    systems: state.systems.filter((s) => s.roomId === room.id).slice(-6).reverse(),
    lineups: state.lineups.filter((l) => l.roomId === room.id).slice(-3).reverse(),
    bench: benchmarkSummary(),
    mutations: state.mutations.filter((m) => m.roomId === room.id).slice(-5).reverse(),
    agentEvo: agentEvolutionList(room),
    stagnant: isStagnant()
  };
}
