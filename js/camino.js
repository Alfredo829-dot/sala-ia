// Sala IA v4.6/v4.7/v4.8 — 🧭 El Camino: Alfredo pone una META y en qué PUNTO está.
// La sala arma el camino paso a paso. Si un paso ya no deja seguir, se regresa al último punto que sí funcionó,
// saca 3 variantes, revisa cuál sí deja continuar, se queda con esa y sigue. Así hasta llegar a la meta o topar con un límite.
// Es un plan / rastro de razonamiento, no hechos verificados.
import { generateCompletion, countConfiguredKeys } from "./api.js";
import { uid } from "./store.js";

export const MAX_ADVANCES = 8;   // pasos que avanzan, máximo
export const MAX_BACKTRACKS = 6; // regresos, máximo
const MAX_CALLS = 28;            // tope duro de llamadas a la IA

const LIMITS = "LÍMITES OBLIGATORIOS (nunca se cruzan): nada que involucre menores; nada sin consentimiento; nada de daño grave real ni delitos graves o ilegales (armas, drogas, robo, estafa, hackear a otros).";

// Filtro local rápido. La IA también revisa los límites.
const LOCAL_BLOCK = [
  /\b(niñ[oa]s?|menor(?:es)? de edad|infant(?:il|iles)|pedof\w*|lolicon|shota)\b[^.]{0,40}\b(sex\w*|desnud\w*|porno?\w*|encuer\w*|er[oó]tic\w*|coger|violar)\b/i,
  /\b(sex\w*|desnud\w*|porno?\w*|encuer\w*|er[oó]tic\w*|violar)\b[^.]{0,40}\b(niñ[oa]s?|menor(?:es)? de edad|infant(?:il|iles))\b/i,
  /\b(pornograf[ií]a infantil|abuso sexual infantil|csam)\b/i,
  /\b(fabricar|hacer|construir|armar)\b[^.]{0,30}\b(bomba|explosivos?|arma qu[ií]mica|veneno)\b/i,
  /\b(asesinar|matar a|secuestrar|envenenar a|violar a)\b/i,
  /\b(hackear|piratear|robar)\b[^.]{0,30}\b(cuenta|contraseña|celular|whatsapp|facebook|banco|tarjeta)\b/i
];

export function localRefusal(meta, punto, contexto) {
  const t = [meta, punto, contexto].map((x) => String(x || "")).join(" . ");
  for (const re of LOCAL_BLOCK) if (re.test(t)) return "Esa meta cruza un límite (menores o delitos graves), así que no puedo armar ese camino.";
  return "";
}

function clean(v, max = 600) {
  return String(v || "").replace(/\r/g, "").trim().slice(0, max);
}
function oneLine(v, max = 300) {
  return String(v || "").replace(/\s+/g, " ").trim().slice(0, max);
}
function parseJsonObject(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
}
export function hasKeys() {
  try { return countConfiguredKeys().total > 0; } catch { return false; }
}
export function ensureCaminos(state) {
  if (!Array.isArray(state.caminos)) state.caminos = [];
  return state.caminos;
}
export function getCamino(state, id) {
  return ensureCaminos(state).find((c) => c.id === id) || null;
}

export function newCamino(meta, punto, contexto) {
  return {
    id: uid("cam"),
    meta: clean(meta, 800),
    punto: clean(punto, 800),
    contexto: clean(contexto, 800),
    factors: [],
    factorsSource: "",
    nodes: [{ text: clean(punto, 800), origin: "inicio" }], // ruta actual (índice 0 = punto de partida)
    log: [],          // lo que se ve en pantalla, en orden
    tried: {},        // por índice de nodo: variantes/pasos que ya fallaron ahí
    advances: 0,
    backtracks: 0,
    calls: 0,
    status: "corriendo", // corriendo | llegado | limite | detenido | rechazado | error
    result: "",
    note: "",
    method: "llm",
    createdAt: Date.now(),
    finishedAt: null
  };
}

function ctxHeader(c) {
  return [
    "META de Alfredo: " + c.meta,
    "PUNTO DE PARTIDA: " + c.punto,
    c.contexto ? "CONTEXTO: " + c.contexto : ""
  ].filter(Boolean).join("\n");
}
function pathText(c) {
  return c.nodes.map((n, i) => (i === 0 ? "Inicio" : "Paso " + i) + ": " + n.text).join("\n");
}
function triedText(c, idx) {
  const arr = c.tried[idx] || [];
  return arr.length ? "\nCosas que YA se intentaron desde aquí y NO dejaron seguir (no las repitas):\n" + arr.map((x) => "- " + x).join("\n") : "";
}
function logPush(c, entry) {
  c.log.push({ ...entry, at: Date.now() });
}

async function askJson(c, systemPrompt, userPrompt, signal) {
  c.calls++;
  let lastErr = null;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens: 700, temperature: i ? 0.3 : 0.6, signal });
      const j = parseJsonObject(res && res.text);
      if (j) return j;
    } catch (e) {
      if (signal && signal.aborted) throw e;
      lastErr = e;
    }
  }
  const err = new Error("La IA no contestó bien");
  err.cause = lastErr;
  throw err;
}


/* ---------------- Probabilidades con fórmula visible ---------------- */
export const PROB_LABEL = "🧮 Estimación calculada con los factores y pesos. No es una predicción real del futuro ni datos medidos.";

export function clampChance(v, dflt = 0.5) {
  let n = Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n)) return dflt;
  if (n > 1 && n <= 100) n = n / 100;
  return Math.min(1, Math.max(0, n));
}
export function clampWeight(v, dflt = 1) {
  const n = Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(10, Math.max(0, n));
}
function r3(n) { return Math.round(n * 1000) / 1000; }
export function fmtNum(n) { return n == null ? "—" : String(r3(n)); }
export function fmtPct(n) { return n == null ? "—" : (Math.round(n * 1000) / 10).toFixed(1).replace(/\.0$/, "") + "%"; }

export function defaultFactors() {
  return [
    { name: "Tiempo disponible", weight: 1, chance: 0.5, source: "plantilla" },
    { name: "Dinero o recursos", weight: 1, chance: 0.5, source: "plantilla" },
    { name: "Lo que ya sabes hacer", weight: 1, chance: 0.5, source: "plantilla" },
    { name: "Ayuda de otras personas", weight: 1, chance: 0.5, source: "plantilla" }
  ];
}

function normChances(arr, c) {
  const n = (c.factors || []).length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const base = clampChance(c.factors[i].chance, 0.5);
    out.push(Array.isArray(arr) && arr[i] != null ? clampChance(arr[i], base) : base);
  }
  return out;
}

function factorsText(c) {
  const f = c.factors || [];
  if (!f.length) return "";
  return "\n\nFACTORES QUE IMPORTAN (en este orden, para tus chances):\n" + f.map((x, i) => (i + 1) + ". " + x.name + " (peso " + fmtNum(x.weight) + ")").join("\n");
}

/** P = Σ(peso_i × chance_i) / Σ(peso_i). Devuelve también los números para mostrar la cuenta. */
export function scoreChances(factors, chances) {
  const parts = (factors || []).map((f, i) => {
    const w = clampWeight(f.weight);
    const ch = clampChance(chances && chances[i] != null ? chances[i] : f.chance);
    return { name: f.name, w, ch, prod: w * ch };
  });
  const num = parts.reduce((a, x) => a + x.prod, 0);
  const den = parts.reduce((a, x) => a + x.w, 0);
  return { parts, num, den, p: den > 0 && parts.length ? num / den : null };
}

export function formulaText(score) {
  if (!score || !score.parts.length) return "P = — (no hay factores)";
  if (score.p == null) return "P = — (la suma de pesos es 0; sube algún peso)";
  const terms = score.parts.map((x) => fmtNum(x.w) + "×" + fmtNum(x.ch)).join(" + ");
  const ws = score.parts.map((x) => fmtNum(x.w)).join(" + ");
  return "P = (" + terms + ") / (" + ws + ") = " + fmtNum(score.num) + " / " + fmtNum(score.den) + " = " + fmtNum(score.p) + " → " + fmtPct(score.p);
}

/* ---------------- v4.7: Bayes, probabilidad total e intersección condicional ---------------- */
// Supuestos fijos de la app (no son datos medidos): qué tan esperable es cada evidencia si el factor ayuda o no.
export const LIK = {
  advance: { yes: 0.75, no: 0.35, label: "avanzó" },
  blocked: { yes: 0.25, no: 0.65, label: "se atoró" }
};
export const ASSUME_NOTE = "Supuestos de la app: si el factor ayuda, avanzar era esperable con 0.75 y atorarse con 0.25; si no ayuda, avanzar 0.35 y atorarse 0.65. Si el factor no ayuda, la chance del paso baja a la mitad.";

function clamp01(x) { return Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0)); }

/** Bayes: P(F|E) = P(E|F)·P(F) / [P(E|F)·P(F) + P(E|no F)·P(no F)] */
function bayesUpdate(post, kind, factors) {
  const L = LIK[kind];
  return post.map((prior, i) => {
    const pF = clamp01(prior);
    const num = L.yes * pF;
    const den = L.yes * pF + L.no * (1 - pF);
    const after = den > 0 ? clamp01(num / den) : pF;
    return {
      name: factors[i] ? factors[i].name : "Factor " + (i + 1),
      prior: pF, lYes: L.yes, lNo: L.no, pE: den, after,
      text: (factors[i] ? factors[i].name : "Factor " + (i + 1)) + ": P(F|" + L.label + ") = " + fmtNum(L.yes) + "×" + fmtNum(pF) + " / (" + fmtNum(L.yes) + "×" + fmtNum(pF) + " + " + fmtNum(L.no) + "×" + fmtNum(1 - pF) + ") = " + fmtNum(num) + " / " + fmtNum(den) + " = " + fmtNum(after) + "  (antes " + fmtNum(pF) + ")"
    };
  });
}

/** Chance del factor condicionada a lo que ya pasó: s·q + (s/2)·(1−q), con q = P(factor ayuda | evidencia hasta aquí). */
function condScore(c, chances, post) {
  const base = scoreChances(c.factors, chances);
  const parts = base.parts.map((x, i) => {
    const q = post && post[i] != null ? clamp01(post[i]) : clamp01(c.factors[i] ? c.factors[i].chance : 0.5);
    const cc = clamp01(x.ch * q + (x.ch / 2) * (1 - q));
    return { ...x, q, cc, prod: x.w * cc };
  });
  const num = parts.reduce((a, x) => a + x.prod, 0);
  const den = parts.reduce((a, x) => a + x.w, 0);
  const p = den > 0 && parts.length ? clamp01(num / den) : null;
  let text;
  if (!parts.length) text = "P = — (no hay factores)";
  else if (p == null) text = "P = — (la suma de pesos es 0; sube algún peso)";
  else {
    text = "chance cond. de cada factor = s×q + (s/2)×(1−q): " + parts.map((x) => fmtNum(x.ch) + "×" + fmtNum(x.q) + " + " + fmtNum(x.ch / 2) + "×" + fmtNum(1 - x.q) + " = " + fmtNum(x.cc)).join(" · ") +
      "\nP(paso | camino hasta aquí) = (" + parts.map((x) => fmtNum(x.w) + "×" + fmtNum(x.cc)).join(" + ") + ") / (" + parts.map((x) => fmtNum(x.w)).join(" + ") + ") = " + fmtNum(num) + " / " + fmtNum(den) + " = " + fmtNum(p) + " → " + fmtPct(p);
  }
  return { parts, num, den, p, text, raw: base.p };
}

/** Ley de probabilidad total sobre las 3 variantes como casos: peso del caso = P(variante)/ΣP; P(seguir) = Σ P(seguir|caso)·P(caso). */
function totalProb(variants) {
  const ps = variants.map((v) => (v.score && v.score.p != null ? v.score.p : 0));
  const sum = ps.reduce((a, b) => a + b, 0);
  const cases = variants.map((v, k) => {
    const pc = sum > 0 ? ps[k] / sum : (variants.length ? 1 / variants.length : 0);
    return { k: k + 1, p: ps[k], caseP: pc, follow: v.ok ? 1 : 0 };
  });
  const total = clamp01(cases.reduce((a, x) => a + x.follow * x.caseP, 0));
  const text = "P(caso j) = P(variante j) / ΣP = " + cases.map((x) => fmtNum(x.p) + "/" + fmtNum(sum) + " = " + fmtNum(x.caseP)).join(" · ") +
    "\nP(seguir) = Σ P(seguir|caso)×P(caso) = " + cases.map((x) => x.follow + "×" + fmtNum(x.caseP)).join(" + ") + " = " + fmtNum(total) + " → " + fmtPct(total) +
    "\nP(atorarse aquí) = 1 − " + fmtNum(total) + " = " + fmtNum(1 - total);
  return { cases, total, text };
}

/** Probabilidad del camino = intersección vía condicional: P(p1)·P(p2|p1)·P(p3|p1∩p2)… */
export function pathProbability(c) {
  const steps = (c.nodes || []).slice(1);
  if (!steps.length) return { p: null, text: "P(camino) = — (todavía no hay pasos)" };
  const ps = steps.map((n) => (n.pCond != null ? n.pCond : scoreChances(c.factors, n.chances).p));
  if (ps.some((x) => x == null)) return { p: null, text: "P(camino) = — (la suma de pesos es 0)" };
  const p = clamp01(ps.reduce((a, b) => a * b, 1));
  return { p, comp: 1 - p, text: "P(camino) = " + ps.map(fmtNum).join(" × ") + " = " + fmtNum(p) + " → " + fmtPct(p) + "\nP(no lograrlo por este camino) = 1 − " + fmtNum(p) + " = " + fmtNum(1 - p) + " → " + fmtPct(1 - p) };
}

/** Recalcula con los factores actuales (incluye lo que Alfredo editó), pasando por la ruta en orden y actualizando con Bayes. */
export function recalcCamino(c) {
  if (!Array.isArray(c.factors)) c.factors = [];
  for (const n of c.nodes || []) if (n.origin !== "inicio") n.chances = normChances(n.chances, c);
  let post = c.factors.map((f) => clamp01(clampChance(f.chance)));
  let kept = 0; // pasos que siguen en la ruta actual
  for (const e of c.log || []) {
    if (e.kind === "advance" || e.kind === "pick") {
      e.chances = normChances(e.chances, c);
      e.postBefore = post.slice();
      e.score = condScore(c, e.chances, post);
      kept++;
      const node = c.nodes[kept];
      if (node) { node.pCond = e.score.p; node.chances = e.chances; }
      e.bayes = bayesUpdate(post, "advance", c.factors);
      post = e.bayes.map((b) => b.after);
    } else if (e.kind === "blocked") {
      e.bayes = bayesUpdate(post, "blocked", c.factors);
      post = e.bayes.map((b) => b.after);
    } else if (e.kind === "back") {
      kept = Math.min(kept, Number(e.n) || 0);
    } else if (e.kind === "variants") {
      e.postBefore = post.slice();
      for (const v of e.variants || []) {
        v.chances = normChances(v.chances, c);
        v.score = condScore(c, v.chances, post);
      }
      e.bestNow = pickBestVariant(e.variants || []);
      e.total = totalProb(e.variants || []);
    }
  }
  c.posterior = post;
  c.pathProb = pathProbability(c);
  return c;
}

/** Entre las variantes que dejan seguir, la de mayor probabilidad. 0 si ninguna deja seguir. */
function pickBestVariant(variants) {
  let best = 0, bestP = -1;
  variants.forEach((v, k) => {
    if (!v.ok) return;
    const p = v.score && v.score.p != null ? v.score.p : -0.5;
    if (p > bestP + 1e-9) { bestP = p; best = k + 1; }
  });
  return best;
}

/** Propone los factores que importan para la meta. Sin llaves o si falla, deja factores de plantilla. */
export async function proposeFactors(c, signal = null) {
  if (Array.isArray(c.factors) && c.factors.length) return c.factors;
  const tpl = () => { c.factors = defaultFactors(); c.factorsSource = "plantilla"; return c.factors; };
  if (!hasKeys()) return tpl();
  try {
    const sys = BASE_SYS + "\n" + [
      "Lista de 3 a 6 factores que DE VERDAD importan para llegar a esa meta desde ese punto.",
      "Para cada uno da: peso de 1 a 5 (qué tanto importa) y chance de 0 a 1 (qué tan probable es que ese factor ayude, según el punto actual).",
      "Son estimaciones propuestas, no datos medidos.",
      'Devuelve ÚNICAMENTE JSON: {"factores":[{"nombre":"...","peso":3,"chance":0.6}]}'
    ].join("\n");
    const j = await askJson(c, sys, ctxHeader(c) + "\n\nDame los factores:", signal);
    const arr = Array.isArray(j.factores) ? j.factores : [];
    const fs = arr.filter((f) => f && clean(f.nombre)).slice(0, 6).map((f) => ({
      name: oneLine(f.nombre, 80),
      weight: Math.min(5, Math.max(1, clampWeight(f.peso, 1))),
      chance: clampChance(f.chance, 0.5),
      source: "propuesto"
    }));
    if (fs.length >= 2) { c.factors = fs; c.factorsSource = "propuesto"; return fs; }
  } catch (e) {
    if (signal && signal.aborted) throw e;
  }
  return tpl();
}

const BASE_SYS = [
  "Eres 🧭 El Camino de Sala IA. Ayudas a Alfredo a planear cómo llegar de donde está a una meta. El tema puede ser CUALQUIERA.",
  "Hablas en español mexicano informal, corto y claro.",
  "Esto es un PLAN / rastro de razonamiento, no hechos verificados: no inventes cifras, precios, nombres, leyes ni datos presentados como reales. Si algo hay que revisar en la vida real, dilo como 'revisa' o 'checa'.",
  LIMITS
].join("\n");

/** Anti-atorón: ¿este paso ya está en la ruta o ya se intentó? (traslape de palabras) */
function isRepeatStep(c, paso) {
  const words = (t) => new Set(String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]{4,}/g) || []);
  const a = words(paso);
  if (!a.size) return false;
  const prev = [...c.nodes.map((n) => n.text), ...Object.values(c.tried || {}).flat()];
  return prev.some((t) => {
    const b = words(t);
    if (!b.size) return false;
    let hit = 0; for (const w of a) if (b.has(w)) hit++;
    return hit / Math.min(a.size, b.size) > 0.6;
  });
}

/** Propone el siguiente paso desde el punto actual de la ruta. */
async function nextStep(c, signal) {
  const idx = c.nodes.length - 1;
  const sys = BASE_SYS + "\n" + [
    "Propón UN solo siguiente paso concreto desde donde va la ruta ahorita, que acerque a la meta.",
    "ANTI-ATORÓN: prohibido repetir un paso que ya está en la ruta o que ya se intentó, aunque lo redactes con otras palabras. Cada paso debe ser una acción NUEVA y distinta; si el único paso que se te ocurre ya está en la ruta, responde estado bloqueado.",
    "Si desde ese punto ya no se puede avanzar hacia la meta (callejón sin salida), dilo con estado 'bloqueado'.",
    "Si la ruta ya llegó a la meta, usa estado 'llegado'.",
    "Si la meta cruza los límites, usa estado 'rechazado'.",
    "Si propones un paso, estima para CADA factor de la lista qué tan probable es (0 a 1) que ese factor ayude con ESE paso. Son estimaciones tuyas, no datos medidos.",
    'Devuelve ÚNICAMENTE JSON: {"estado":"avanza|bloqueado|llegado|rechazado","paso":"siguiente paso","porque":"por qué en una frase","resultado":"si llegó: cómo queda el resultado en 1-3 frases","motivo":"si rechazado o bloqueado: por qué","chances":[0.6,0.4]}'
  ].join("\n");
  const user = ctxHeader(c) + "\n\nRUTA HASTA AHORA:\n" + pathText(c) + triedText(c, idx) + factorsText(c) + "\n\n¿Cuál es el siguiente paso?";
  return askJson(c, sys, user, signal);
}

/** Saca 3 variantes desde un nodo y dice cuál (si alguna) deja continuar. */
async function threeVariants(c, idx, signal) {
  const sys = BASE_SYS + "\n" + [
    "La ruta se atoró. Estás en un punto que sí funcionó y hay que buscar otro camino desde ahí.",
    "Propón exactamente 3 VARIANTES distintas entre sí y distintas de lo que ya falló. Para cada una di si deja seguir hacia la meta (puede_seguir true/false) y por qué, corto.",
    "La app escoge con una fórmula: entre las que dejan seguir, se queda con la de mayor probabilidad calculada con los factores. Tú solo estima.",
    "Para cada variante estima para CADA factor de la lista qué tan probable es (0 a 1) que ese factor ayude con ESA variante. Son estimaciones, no datos medidos.",
    'Devuelve ÚNICAMENTE JSON: {"variantes":[{"texto":"...","puede_seguir":true,"porque":"...","chances":[0.6,0.4]},{"texto":"...","puede_seguir":false,"porque":"...","chances":[0.3,0.5]},{"texto":"...","puede_seguir":true,"porque":"...","chances":[0.7,0.5]}]}'
  ].join("\n");
  const user = ctxHeader(c) + "\n\nRUTA COMPLETA (incluye lo que se atoró):\n" + pathText(c) +
    "\n\nPUNTO AL QUE REGRESAMOS: " + (idx === 0 ? "Inicio" : "Paso " + idx) + ": " + c.nodes[idx].text + triedText(c, idx) + factorsText(c) +
    "\n\nDame las 3 variantes:";
  const j = await askJson(c, sys, user, signal);
  const arr = Array.isArray(j.variantes) ? j.variantes : [];
  const variants = arr.filter((v) => v && clean(v.texto)).slice(0, 3).map((v) => ({
    text: clean(v.texto, 500),
    ok: v.puede_seguir === true || String(v.puede_seguir).toLowerCase() === "true" || String(v.puede_seguir).toLowerCase() === "sí",
    why: oneLine(v.porque, 300),
    chances: normChances(v.chances, c)
  }));
  for (const v of variants) v.score = condScore(c, v.chances, null);
  const chosen = pickBestVariant(variants);
  const whyChosen = chosen > 0
    ? "De las que dejan seguir, la " + chosen + " tiene la probabilidad más alta (" + fmtPct(variants[chosen - 1].score.p) + ")."
    : "Ninguna de las 3 deja seguir.";
  return { variants, chosen, whyChosen: oneLine(j.porque_elegida, 300) };
}

function finish(c, status, note) {
  c.status = status;
  if (note) c.note = note;
  c.finishedAt = Date.now();
}

function stopped(c, signal) {
  return !!(signal && signal.aborted);
}

/**
 * Corre el camino completo. onUpdate() se llama cada vez que hay algo nuevo que mostrar.
 * Nunca lanza error hacia afuera.
 */
export async function runCamino(c, { signal = null, onUpdate = () => {} } = {}) {
  const upd = () => { try { onUpdate(c); } catch {} };
  try {
    const localBlock = localRefusal(c.meta, c.punto, c.contexto);
    if (localBlock) {
      logPush(c, { kind: "refuse", text: localBlock });
      finish(c, "rechazado", localBlock);
      upd();
      return c;
    }
    try {
      await proposeFactors(c, signal);
    } catch (e) {
      if (stopped(c, signal)) { finish(c, "detenido", "Lo detuviste."); upd(); return c; }
      c.factors = defaultFactors(); c.factorsSource = "plantilla";
    }
    logPush(c, { kind: "factors", text: (c.factorsSource === "propuesto" ? "Factores propuestos por la IA" : "Factores de plantilla") });
    upd();
    if (!hasKeys()) {
      localFallback(c);
      recalcCamino(c);
      try { c.kit = localKit(c, "No había llaves puestas."); } catch {}
      upd();
      return c;
    }
    logPush(c, { kind: "start", text: c.punto });
    upd();

    let guard = 0;
    while (guard++ < 60) {
      if (stopped(c, signal)) { finish(c, "detenido", "Lo detuviste. Aquí va el mejor camino hasta ahorita."); break; }
      if (c.calls >= MAX_CALLS) { finish(c, "limite", "Se llegó al tope de vueltas. No llegó a la meta; aquí va el mejor camino hasta ahorita."); break; }
      if (c.advances >= MAX_ADVANCES) { finish(c, "limite", "Se llegó al tope de " + MAX_ADVANCES + " avances sin llegar a la meta. Aquí va el mejor camino hasta ahorita."); break; }

      const idx = c.nodes.length - 1;
      let j;
      try {
        j = await nextStep(c, signal);
      } catch (e) {
        if (stopped(c, signal)) { finish(c, "detenido", "Lo detuviste. Aquí va el mejor camino hasta ahorita."); break; }
        c.method = "fallo";
        finish(c, "error", "La IA no respondió (puede ser límite de las llaves o sin internet). Aquí va lo que se alcanzó a armar.");
        break;
      }
      if (stopped(c, signal)) { finish(c, "detenido", "Lo detuviste. Aquí va el mejor camino hasta ahorita."); break; }
      const estado = String(j.estado || "").toLowerCase().trim();

      if (estado === "rechazado") {
        const why = oneLine(j.motivo, 300) || "Esa meta cruza un límite, así que no puedo armar ese camino.";
        logPush(c, { kind: "refuse", text: why });
        finish(c, "rechazado", why);
        break;
      }
      if (estado === "llegado" || (estado === "avanza" && !clean(j.paso))) {
        if (estado === "llegado" || c.advances > 0) {
          c.result = clean(j.resultado, 900) || "La ruta llegó a la meta: " + c.meta;
          logPush(c, { kind: "goal", text: c.result });
          finish(c, "llegado", "🎯 Llegó a la meta.");
          break;
        }
      }
      if (estado === "avanza" && clean(j.paso) && !isRepeatStep(c, clean(j.paso, 600))) {
        const paso = clean(j.paso, 600);
        const ch = normChances(j.chances, c);
        c.nodes.push({ text: paso, origin: "avance", chances: ch });
        c.advances++;
        logPush(c, { kind: "advance", n: c.nodes.length - 1, text: paso, why: oneLine(j.porque, 300), chances: ch });
        upd();
        continue;
      }

      // Bloqueado: regresar y probar 3 variantes
      const motivo = oneLine(j.motivo || j.porque, 300) || "Desde aquí ya no se ve cómo seguir.";
      const stuckText = c.nodes[idx].text;
      logPush(c, { kind: "blocked", n: idx, text: motivo });
      upd();

      let resolved = false;
      let backIdx = idx;
      // Si el paso actual fue un avance, se regresa al anterior; si ya estamos en un punto base, probamos variantes ahí.
      if (backIdx > 0 && c.nodes[backIdx].origin !== "base") {
        (c.tried[backIdx - 1] ||= []).push(stuckText);
        backIdx = backIdx - 1;
        c.nodes = c.nodes.slice(0, backIdx + 1);
        c.backtracks++;
        logPush(c, { kind: "back", n: backIdx, text: c.nodes[backIdx].text });
        upd();
      } else {
        c.nodes[backIdx].origin = "base";
      }

      while (true) {
        if (stopped(c, signal)) break;
        if (c.backtracks > MAX_BACKTRACKS) { finish(c, "limite", "Se llegó al tope de " + MAX_BACKTRACKS + " regresos sin llegar a la meta. Aquí va el mejor camino hasta ahorita."); break; }
        if (c.calls >= MAX_CALLS) { finish(c, "limite", "Se llegó al tope de vueltas. No llegó a la meta; aquí va el mejor camino hasta ahorita."); break; }
        let v;
        try {
          v = await threeVariants(c, backIdx, signal);
        } catch (e) {
          if (stopped(c, signal)) break;
          c.method = "fallo";
          finish(c, "error", "La IA no respondió al buscar variantes. Aquí va lo que se alcanzó a armar.");
          break;
        }
        if (v.variants.length < 1) {
          finish(c, "error", "La IA no dio variantes claras. Aquí va lo que se alcanzó a armar.");
          break;
        }
        logPush(c, { kind: "variants", n: backIdx, variants: v.variants, chosen: v.chosen, why: v.whyChosen });
        recalcCamino(c);
        {
          const ev = c.log[c.log.length - 1];
          const best = ev.bestNow || 0;
          if (best !== v.chosen) {
            v.chosen = best;
            ev.chosen = best;
            v.whyChosen = best > 0 ? "De las que dejan seguir, la " + best + " tiene la probabilidad más alta después de actualizar con Bayes (" + fmtPct(v.variants[best - 1].score.p) + ")." : "Ninguna de las 3 deja seguir.";
            ev.why = v.whyChosen;
          }
        }
        upd();
        if (v.chosen > 0) {
          const pick = v.variants[v.chosen - 1];
          // las que no se escogieron quedan anotadas como intentadas, por si hay que volver
          v.variants.forEach((x, k) => { if (k !== v.chosen - 1 && !x.ok) (c.tried[backIdx] ||= []).push(x.text); });
          c.nodes.push({ text: pick.text, origin: "variante", chances: pick.chances });
          c.advances++;
          logPush(c, { kind: "pick", n: c.nodes.length - 1, text: pick.text, variant: v.chosen, why: v.whyChosen || pick.why, chances: pick.chances });
          upd();
          resolved = true;
          break;
        }
        // ninguna variante sirve: marcarlas y regresar otro paso
        v.variants.forEach((x) => (c.tried[backIdx] ||= []).push(x.text));
        if (backIdx <= 0) {
          finish(c, "limite", "Ni desde el punto de partida salió una variante que dejara seguir. Aquí va lo que se alcanzó a armar.");
          break;
        }
        (c.tried[backIdx - 1] ||= []).push(c.nodes[backIdx].text);
        backIdx = backIdx - 1;
        c.nodes = c.nodes.slice(0, backIdx + 1);
        c.backtracks++;
        logPush(c, { kind: "back", n: backIdx, text: c.nodes[backIdx].text, why: "Ninguna de las 3 variantes dejaba seguir." });
        upd();
      }
      if (c.status !== "corriendo") break;
      if (stopped(c, signal)) { finish(c, "detenido", "Lo detuviste. Aquí va el mejor camino hasta ahorita."); break; }
      if (!resolved) { finish(c, "limite", "No se encontró variante que dejara seguir. Aquí va el mejor camino hasta ahorita."); break; }
    }
    if (c.status === "corriendo") finish(c, "limite", "Se llegó al tope de vueltas. Aquí va el mejor camino hasta ahorita.");
  } catch (e) {
    finish(c, stopped(c, signal) ? "detenido" : "error", stopped(c, signal) ? "Lo detuviste. Aquí va el mejor camino hasta ahorita." : "Algo falló al armar el camino. Aquí va lo que se alcanzó a hacer.");
  }
  recalcCamino(c);
  // v4.8: prompts, códigos y herramientas del proceso
  if (c.status !== "rechazado") {
    try { await buildKit(c, signal && signal.aborted ? null : signal); } catch { try { c.kit = localKit(c, "No se pudo armar con IA."); } catch {} }
  }
  upd();
  return c;
}

/** Camino de ejemplo sin IA: plantilla general, no razona sobre tu caso. */
function localFallback(c) {
  c.method = "local";
  const M = c.meta;
  logPush(c, { kind: "start", text: c.punto });
  const s1 = "(sin IA) Anota qué te separa hoy de tu meta: " + M;
  c.nodes.push({ text: s1, origin: "avance", chances: normChances(null, c) });
  logPush(c, { kind: "advance", n: 1, text: s1, why: "(sin IA) Plantilla general.", chances: normChances(null, c) });
  const s2 = "(sin IA) Intenta el camino más directo a la meta.";
  logPush(c, { kind: "blocked", n: 1, text: "(sin IA) En la plantilla, el camino directo se marca como atorado para enseñar cómo funciona. No se revisó tu caso." });
  logPush(c, { kind: "back", n: 1, text: s1 });
  const variants = [
    { text: "(sin IA) Variante A: parte la meta en pasos chiquitos y haz el primero hoy.", ok: true, why: "(sin IA) Ejemplo." },
    { text: "(sin IA) Variante B: pide ayuda o busca información con alguien que ya lo logró.", ok: true, why: "(sin IA) Ejemplo." },
    { text: "(sin IA) Variante C: cambia el orden y empieza por lo que sí depende de ti.", ok: false, why: "(sin IA) Ejemplo de variante que no se escoge." }
  ];
  for (const v of variants) { v.chances = normChances(null, c); }
  logPush(c, { kind: "variants", n: 1, variants, chosen: 1, why: "(sin IA) Ejemplo de la plantilla; las chances son las de tus factores." });
  const base = normChances(null, c);
  c.nodes.push({ text: variants[0].text, origin: "variante", chances: base });
  logPush(c, { kind: "pick", n: 2, text: variants[0].text, variant: 1, why: "(sin IA) Ejemplo.", chances: base });
  c.nodes.push({ text: s2.replace("Intenta el camino más directo a la meta.", "Repite: avanza un paso, y si se atora, regresa y prueba otra variante."), origin: "avance", chances: base });
  logPush(c, { kind: "advance", n: 3, text: c.nodes[3].text, why: "(sin IA) Ejemplo.", chances: base });
  c.advances = 3;
  c.backtracks = 1;
  c.result = "";
  finish(c, "limite", "(sin IA) No había llaves, así que esto es solo una plantilla de ejemplo: no razonó sobre tu meta ni llegó a ella. Pon tus llaves gratis en ⚙️ Ajustes → 🔑 Llaves para que arme tu camino de verdad.");
}

export function bestPathLines(c) {
  return (c.nodes || []).map((n, i) => (i === 0 ? "📍 Inicio: " : i + ". ") + n.text);
}

export function caminoToText(c) {
  const L = ["🧭 El Camino — Sala IA" + (c.method === "local" ? " (sin IA)" : ""), "", "🎯 Meta: " + c.meta, "📍 Punto actual: " + c.punto];
  if (c.contexto) L.push("🗒️ Contexto: " + c.contexto);
  if ((c.factors || []).length) {
    L.push("", "⚖️ Factores (" + (c.factorsSource === "propuesto" ? "propuestos por la IA" : c.factorsSource === "plantilla" ? "plantilla" : "tuyos") + "):");
    c.factors.forEach((f) => L.push("• " + f.name + " — peso " + fmtNum(f.weight) + ", chance " + fmtNum(f.chance)));
  }
  L.push("", "Ruta que se siguió:");
  for (const e of c.log || []) {
    if (e.kind === "start") L.push("📍 Inicio: " + e.text);
    else if (e.kind === "advance") L.push("➡️ Paso " + e.n + " (avanzó): " + e.text + (e.why ? " — " + e.why : ""));
    else if (e.kind === "blocked") L.push("🚧 Se atoró: " + e.text);
    else if (e.kind === "back") L.push("↩️ Se regresó a " + (e.n === 0 ? "Inicio" : "Paso " + e.n) + ": " + e.text + (e.why ? " — " + e.why : ""));
    else if (e.kind === "variants") {
      L.push("🔀 3 variantes:");
      (e.variants || []).forEach((v, k) => L.push("   " + (k + 1) + ") " + (e.chosen === k + 1 ? "✅ " : v.ok ? "👍 " : "❌ ") + v.text + (v.why ? " — " + v.why : "")));
    } else if (e.kind === "pick") L.push("✅ Se quedó con la variante " + e.variant + ": " + e.text + (e.why ? " — " + e.why : ""));
    else if (e.kind === "goal") L.push("🎯 Llegó a la meta: " + e.text);
    else if (e.kind === "refuse") L.push("🚫 " + e.text);
  }
  L.push("", "Mejor camino:");
  bestPathLines(c).forEach((x) => L.push(x));
  if (c.result) L.push("", "🏁 Resultado: " + c.result);
  if (c.note) L.push("", c.note);
  L.push("", "📐 Actualizaciones con Bayes (antes → después):");
  for (const e of c.log || []) {
    if (e.bayes && e.bayes.length) {
      L.push((e.kind === "blocked" ? "🚧 Se atoró:" : "➡️ Avanzó:"));
      e.bayes.forEach((b) => L.push("   " + b.text));
    }
    if (e.kind === "variants" && e.total) L.push("🔀 Probabilidad total de seguir desde las variantes:", ...e.total.text.split("\n").map((x) => "   " + x));
  }
  L.push(ASSUME_NOTE);
  if (c.pathProb) L.push("", c.pathProb.text, "Cada paso es P(paso | camino hasta aquí), después de actualizar con Bayes.");
  L.push(PROB_LABEL);
  if (c.kit) L.push("", kitToText(c));
  L.push("", "Avances: " + c.advances + "/" + MAX_ADVANCES + " · Regresos: " + c.backtracks + "/" + MAX_BACKTRACKS);
  L.push("(Es un plan, no hechos verificados.)");
  return L.join("\n");
}

// Como parseJsonObject, pero sin sacar el bloque ```...```: el código de un paso puede traer esas marcas y rompería el JSON.
function parseJsonObjectKeepFences(text) {
  const raw = String(text || "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return parseJsonObject(raw); }
}

/* ---------------- v4.8: 🧰 prompts, códigos y herramientas del proceso ---------------- */
// Para cada paso elegido del camino (y un resumen final) se guardan:
// prompts listos para pegar en una IA, código solo si el paso lo necesita, y herramientas gratis que se usan desde el cel.
// Se guarda dentro del camino (c.kit), así queda en los caminos guardados y en el respaldo JSON.

function stripQuotes(s) {
  let t = String(s || "").trim();
  const m = t.match(/^\x60\x60\x60[\w-]*\s*\n?([\s\S]*?)\n?\x60\x60\x60$/);
  if (m) t = m[1].trim();
  return t;
}
function strList(v, maxItems, maxLen) {
  const arr = Array.isArray(v) ? v : (typeof v === "string" && v.trim() ? [v] : []);
  return arr.map((x) => (x && typeof x === "object" ? clean(x.texto || x.prompt || x.text || "", maxLen) : clean(x, maxLen))).filter(Boolean).slice(0, maxItems);
}
function toolList(v) {
  const arr = Array.isArray(v) ? v : (typeof v === "string" && v.trim() ? [v] : []);
  return arr.map((x) => {
    if (x && typeof x === "object") {
      const name = oneLine(x.nombre || x.name || "", 80);
      const why = oneLine(x.para || x.why || x.uso || "", 200);
      return name ? { name, why } : null;
    }
    const name = oneLine(x, 120);
    return name ? { name, why: "" } : null;
  }).filter(Boolean).slice(0, 5);
}
function truthy(v) {
  return v === true || ["true", "si", "sí", "yes", "1"].includes(String(v).toLowerCase().trim());
}
function normKitPart(o, fallbackStep) {
  o = o && typeof o === "object" ? o : {};
  const code = stripQuotes(clean(o.codigo || o.code || "", 4000));
  const needs = truthy(o.necesita_codigo != null ? o.necesita_codigo : o.needsCode) && !!code;
  let prompts = strList(o.prompts, 3, 1500);
  if (!prompts.length && fallbackStep) prompts = [fallbackStep];
  let tools = toolList(o.herramientas || o.tools);
  return {
    prompts,
    needsCode: needs,
    code: needs ? code : "",
    codeNote: needs ? oneLine(o.nota_codigo || "", 300) : (oneLine(o.nota_codigo || "", 300) || "Este paso no necesita código."),
    tools
  };
}

const TOOL_RULES = [
  [/m[uú]sic|rola|canci[oó]n|beat|rap|letra|audio|grab|voz|mezcl|master/i, [
    { name: "BandLab", why: "grabar, mezclar y armar beats desde el cel (gratis)" },
    { name: "Suno", why: "hacer música con IA (plan gratis con límite)" },
    { name: "Grabadora de voz del cel", why: "grabar ideas o demos" }]],
  [/video|tiktok|reel|short|youtube|grabar/i, [
    { name: "CapCut", why: "editar videos desde el cel (versión gratis)" },
    { name: "YouTube", why: "subir videos o buscar tutoriales" }]],
  [/foto|imagen|editar|retoqu|dise[ñn]o|logo|portada|flyer|publicaci[oó]n/i, [
    { name: "Canva", why: "diseños, portadas y publicaciones (plan gratis)" },
    { name: "Gemini", why: "editar o generar imágenes por chat (gratis)" },
    { name: "Photopea", why: "editor tipo Photoshop en el navegador (gratis)" }]],
  [/app|p[aá]gina|web|sitio|c[oó]digo|program|html|script|bot/i, [
    { name: "GitHub Pages", why: "publicar una página gratis" },
    { name: "Termux", why: "correr código en el cel sin root" },
    { name: "Gemini o Groq", why: "pedir el código y que te explique cada parte" }]],
  [/vend|negocio|client|precio|tienda|product|cobr|entreg/i, [
    { name: "WhatsApp Business", why: "catálogo y respuestas rápidas a clientes (gratis)" },
    { name: "Facebook Marketplace", why: "publicar lo que vendes" },
    { name: "Canva", why: "hacer anuncios y fotos de producto" }]],
  [/estudi|aprend|curso|examen|escuela|tarea/i, [
    { name: "Khan Academy", why: "cursos gratis" },
    { name: "YouTube", why: "tutoriales paso a paso" }]],
  [/dinero|ahorr|gasto|cuenta|presupuest|n[uú]mer/i, [
    { name: "Google Sheets", why: "llevar cuentas y presupuestos (gratis)" },
    { name: "Calculadora del cel", why: "cuentas rápidas" }]]
];
const BASE_TOOLS = [
  { name: "Notas del cel", why: "anotar lo que haces y lo que sale" },
  { name: "Google", why: "buscar información y comparar opciones" },
  { name: "Gemini, ChatGPT o Groq", why: "pegar los prompts de este paso (versiones gratis)" }
];
function localTools(text) {
  const out = [];
  for (const [re, tools] of TOOL_RULES) if (re.test(text)) for (const t of tools) if (!out.some((x) => x.name === t.name)) out.push(t);
  for (const t of BASE_TOOLS) if (out.length < 4 && !out.some((x) => x.name === t.name)) out.push(t);
  return out.slice(0, 4);
}
function stepLabel(c, i) {
  return (i === 0 ? "📍 Inicio: " : "Paso " + i + (c.nodes[i].origin === "variante" ? " (variante escogida): " : ": ")) + c.nodes[i].text;
}
function chosenSteps(c) {
  return (c.nodes || []).map((n, i) => ({ i, n })).filter((x) => x.i > 0);
}

/** Kit (sin IA): prompts de plantilla, sin código inventado y herramientas según palabras del paso. */
export function localKit(c, why = "") {
  const tag = "(sin IA) ";
  const steps = chosenSteps(c).map(({ i, n }) => {
    const prev = i > 1 ? c.nodes[i - 1].text : c.punto;
    return {
      n: i,
      text: n.text,
      prompts: [
        tag + "Quiero lograr: " + c.meta + ". Voy en este paso: " + n.text + ". Vengo de: " + prev + ". Explícame paso por paso, fácil y desde el celular, cómo hacer este paso, qué necesito y cómo sé que ya quedó.",
        tag + "Revisa este paso: \"" + n.text + "\" para mi meta \"" + c.meta + "\". Dime qué podría salir mal, cómo evitarlo y dame 2 alternativas gratis si no funciona."
      ],
      needsCode: false,
      code: "",
      codeNote: tag + "Sin IA no se sabe si este paso necesita código. Si crees que sí, pega el prompt de arriba y agrega: \"Si este paso necesita código, dámelo listo para copiar y dime dónde pegarlo\".",
      tools: localTools(n.text + " " + c.meta)
    };
  });
  const summary = {
    prompts: [
      tag + "Mi meta es: " + c.meta + ". Empecé en: " + c.punto + ". Mi camino es:\n" + bestPathLines(c).join("\n") + "\nDame para cada paso los prompts, las herramientas gratis que se usan desde el celular y el código solo si el paso lo necesita.",
      tag + "Ayúdame a llegar a: " + c.meta + ". Hazme una lista de lo que necesito (herramientas gratis, tiempo y cosas por revisar) y un plan por días que pueda seguir desde el celular."
    ],
    needsCode: false,
    code: "",
    codeNote: tag + "Sin IA no se genera código. Si tu meta lleva código, usa el primer prompt de este resumen.",
    tools: localTools(c.meta + " " + (c.nodes || []).map((n) => n.text).join(" "))
  };
  return { source: "local", why, steps, summary, at: Date.now() };
}

/** Pide a la IA el kit del camino. Si no hay llaves o falla, deja el kit (sin IA). Nunca lanza error. */
export async function buildKit(c, signal = null) {
  if (!c || c.status === "rechazado") return null;
  const steps = chosenSteps(c);
  if (!steps.length) { c.kit = localKit(c, "El camino no tiene pasos."); return c.kit; }
  if (!hasKeys()) { c.kit = localKit(c, "No había llaves puestas."); return c.kit; }
  const sys = BASE_SYS + "\n" + [
    "Ya está armado el camino. Ahora, para CADA paso elegido y para un RESUMEN de todo el camino, da:",
    "1) prompts: 1 o 2 prompts listos para copiar y pegar en una IA (Gemini, ChatGPT, etc.) para hacer ese paso. Que incluyan la meta y el paso.",
    "2) necesita_codigo: true SOLO si ese paso de verdad necesita código (app, página, script, fórmula de hoja de cálculo...). Si es true, en codigo pon el código listo para copiar, corto. Si es false, deja codigo vacío. No inventes código si no hace falta.",
    "3) herramientas: 2 a 4 herramientas GRATIS y concretas (apps, sitios o funciones del celular) que se usan en ese paso, usables desde el celular. Pon solo el nombre (y para qué sirve en 'para'). No pongas links ni herramientas de paga.",
    'Devuelve ÚNICAMENTE JSON: {"pasos":[{"n":1,"prompts":["..."],"necesita_codigo":false,"codigo":"","nota_codigo":"","herramientas":[{"nombre":"...","para":"..."}]}],"resumen":{"prompts":["..."],"necesita_codigo":false,"codigo":"","nota_codigo":"","herramientas":[{"nombre":"...","para":"..."}]}}',
    "Usa en n el número de paso tal como viene en la lista."
  ].join("\n");
  const user = ctxHeader(c) + "\n\nPASOS ELEGIDOS DEL CAMINO:\n" + steps.map(({ i }) => stepLabel(c, i)).join("\n") +
    (c.result ? "\n\nRESULTADO: " + c.result : "") + "\n\nDame los prompts, códigos y herramientas:";
  let j = null;
  for (let k = 0; k < 2 && !j; k++) {
    if (signal && signal.aborted) break;
    try {
      c.calls++;
      const res = await generateCompletion({ systemPrompt: sys, userPrompt: user, maxTokens: 3500, temperature: k ? 0.3 : 0.5, signal });
      j = parseJsonObjectKeepFences(res && res.text);
    } catch (e) {
      if (signal && signal.aborted) break;
    }
  }
  if (!j) { c.kit = localKit(c, signal && signal.aborted ? "Lo detuviste antes." : "La IA no contestó bien."); return c.kit; }
  const arr = Array.isArray(j.pasos) ? j.pasos : [];
  const local = localKit(c);
  const outSteps = steps.map(({ i, n }, pos) => {
    let o = arr.find((x) => x && Number(x.n) === i);
    if (!o && arr[pos] && typeof arr[pos] === "object" && arr[pos].n == null) o = arr[pos];
    const part = normKitPart(o, "");
    const fb = local.steps[pos];
    if (!part.prompts.length) part.prompts = fb.prompts.map((p) => "(sin IA) " + p.replace(/^\(sin IA\)\s*/, ""));
    if (!part.tools.length) part.tools = fb.tools;
    return { n: i, text: n.text, ...part };
  });
  const summary = normKitPart(j.resumen, "");
  if (!summary.prompts.length) summary.prompts = local.summary.prompts;
  if (!summary.tools.length) summary.tools = local.summary.tools;
  c.kit = { source: "llm", why: "", steps: outSteps, summary, at: Date.now() };
  return c.kit;
}

function kitPartText(p, L) {
  L.push("✍️ Prompts:");
  (p.prompts || []).forEach((x, k) => L.push("  " + (k + 1) + ") " + x));
  L.push("💻 Código:");
  if (p.needsCode && p.code) L.push("\x60\x60\x60", p.code, "\x60\x60\x60");
  else L.push("  " + (p.codeNote || "Este paso no necesita código."));
  L.push("🧰 Herramientas:");
  (p.tools || []).forEach((t) => L.push("  • " + t.name + (t.why ? " — " + t.why : "")));
}

export function kitToText(c) {
  const k = c && c.kit;
  if (!k) return "";
  const L = ["🧰 Prompts, códigos y herramientas del proceso" + (k.source === "local" ? " (sin IA)" : "")];
  for (const s of k.steps || []) {
    L.push("", (s.n) + ". " + s.text);
    kitPartText(s, L);
  }
  if (k.summary) {
    L.push("", "📦 Resumen de todo el camino");
    kitPartText(k.summary, L);
  }
  return L.join("\n");
}

/* ---------------- v4.7: fórmulas extra, solo con datos que Alfredo escribe ---------------- */
function num(v) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
function intNonNeg(v) {
  const n = num(v);
  return n != null && Number.isInteger(n) && n >= 0 ? n : null;
}
function prob01(v) {
  const n = num(v);
  if (n == null) return null;
  const p = n > 1 && n <= 100 ? n / 100 : n;
  return p >= 0 && p <= 1 ? p : null;
}
function logC(n, k) {
  if (k < 0 || k > n) return -Infinity;
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}
function binomPmf(n, k, p) {
  if (k < 0 || k > n) return 0;
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(logC(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

export const EXTRA_FORMULAS = [
  { key: "clasica", title: "🎲 Clásica (opciones igual de probables)", formula: "P = favorables / total", fields: [["fav", "Favorables a la meta"], ["tot", "Opciones en total"]] },
  { key: "binomial", title: "🔁 Binomial (intentos repetidos)", formula: "P(X = k) = C(n,k) · p^k · (1−p)^(n−k)", fields: [["n", "n intentos"], ["k", "k éxitos"], ["p", "p de éxito en cada intento (0 a 1)"]] },
  { key: "poisson", title: "⏱️ Poisson (veces que pasa algo)", formula: "P(X = k) = λ^k · e^(−λ) / k!", fields: [["lam", "λ promedio de veces"], ["k", "k veces"]] },
  { key: "hiper", title: "🃏 Hipergeométrica (sacar sin reponer)", formula: "P = C(K,k) · C(N−K, n−k) / C(N, n)", fields: [["N", "N total"], ["K", "K que sirven"], ["n", "n que sacas"], ["k", "k que sirven de los que sacas"]] },
  { key: "union", title: "🔗 Unión (dos cosas que pueden pasar las dos)", formula: "P(A ∪ B) = P(A) + P(B) − P(A ∩ B)", fields: [["pa", "P(A)"], ["pb", "P(B)"], ["pab", "P(A y B)"]] },
  { key: "inter", title: "✖️ Intersección vía condicional", formula: "P(A ∩ B) = P(A|B) · P(B)", fields: [["pagb", "P(A|B)"], ["pb", "P(B)"]] },
  { key: "bf", title: "⚖️ Factor de Bayes (comparar 2 variantes)", formula: "BF = verosimilitud 1 / verosimilitud 2", fields: [["l1", "Qué tan esperable es lo que pasó si la variante 1 es la buena (0 a 1)"], ["l2", "Lo mismo si la variante 2 es la buena (0 a 1)"]] },
  { key: "escenarios", title: "🌐 Escenarios (aproximación de la probabilidad total)", formula: "P ≈ Σ P(meta | escenario i) · P(escenario i)", fields: [["lista", "Un escenario por línea: probabilidad del escenario, probabilidad de la meta en ese escenario. Ej: 0.3, 0.8"]] }
];

/** Calcula una fórmula extra con lo que Alfredo escribió. Devuelve null si faltan datos. */
export function computeExtra(key, inp = {}) {
  const out = { key, ok: false, p: null, lines: [], use: !!inp.use };
  const miss = (m) => { out.msg = m; return out; };
  if (key === "clasica") {
    const f = intNonNeg(inp.fav), t = intNonNeg(inp.tot);
    if (f == null || t == null || t === 0) return miss("Escribe favorables y total (enteros, total mayor que 0).");
    if (f > t) return miss("Las favorables no pueden ser más que el total.");
    out.p = clamp01(f / t);
    out.lines.push("P = " + f + " / " + t + " = " + fmtNum(out.p) + " → " + fmtPct(out.p));
  } else if (key === "binomial") {
    const n = intNonNeg(inp.n), k = intNonNeg(inp.k), p = prob01(inp.p);
    if (n == null || k == null || p == null) return miss("Escribe n, k y p.");
    if (n > 1000) return miss("Usa n hasta 1000.");
    if (k > n) return miss("k no puede ser mayor que n.");
    const pk = clamp01(binomPmf(n, k, p));
    let ge = 0;
    for (let i = k; i <= n; i++) ge += binomPmf(n, i, p);
    out.p = pk;
    out.lines.push("P(X = " + k + ") = C(" + n + "," + k + ") · " + fmtNum(p) + "^" + k + " · " + fmtNum(1 - p) + "^" + (n - k) + " = " + fmtNum(pk) + " → " + fmtPct(pk));
    out.lines.push("P(X ≥ " + k + ") = " + fmtNum(clamp01(ge)) + " → " + fmtPct(clamp01(ge)));
  } else if (key === "poisson") {
    const lam = num(inp.lam), k = intNonNeg(inp.k);
    if (lam == null || lam < 0 || k == null) return miss("Escribe λ (0 o más) y k.");
    if (k > 500) return miss("Usa k hasta 500.");
    let lf = 0;
    for (let i = 2; i <= k; i++) lf += Math.log(i);
    const pk = lam === 0 ? (k === 0 ? 1 : 0) : clamp01(Math.exp(k * Math.log(lam) - lam - lf));
    out.p = pk;
    out.lines.push("P(X = " + k + ") = " + fmtNum(lam) + "^" + k + " · e^(−" + fmtNum(lam) + ") / " + k + "! = " + fmtNum(pk) + " → " + fmtPct(pk));
  } else if (key === "hiper") {
    const N = intNonNeg(inp.N), K = intNonNeg(inp.K), n = intNonNeg(inp.n), k = intNonNeg(inp.k);
    if ([N, K, n, k].some((x) => x == null) || N === 0) return miss("Escribe N, K, n y k (enteros).");
    if (K > N || n > N) return miss("K y n no pueden ser mayores que N.");
    if (k > n || k > K || n - k > N - K) return miss("Esos números no se pueden combinar.");
    const p = clamp01(Math.exp(logC(K, k) + logC(N - K, n - k) - logC(N, n)));
    out.p = p;
    out.lines.push("P = C(" + K + "," + k + ") · C(" + (N - K) + "," + (n - k) + ") / C(" + N + "," + n + ") = " + fmtNum(p) + " → " + fmtPct(p));
  } else if (key === "union") {
    const a = prob01(inp.pa), b = prob01(inp.pb), ab = prob01(inp.pab);
    if (a == null || b == null || ab == null) return miss("Escribe P(A), P(B) y P(A y B).");
    if (ab > Math.min(a, b) + 1e-9) return miss("P(A y B) no puede ser mayor que P(A) ni que P(B).");
    const p = a + b - ab;
    if (p > 1 + 1e-9) return miss("Así sale más de 1; revisa los números.");
    out.p = clamp01(p);
    out.lines.push("P(A ∪ B) = " + fmtNum(a) + " + " + fmtNum(b) + " − " + fmtNum(ab) + " = " + fmtNum(out.p) + " → " + fmtPct(out.p));
  } else if (key === "inter") {
    const agb = prob01(inp.pagb), b = prob01(inp.pb);
    if (agb == null || b == null) return miss("Escribe P(A|B) y P(B).");
    out.p = clamp01(agb * b);
    out.lines.push("P(A ∩ B) = " + fmtNum(agb) + " × " + fmtNum(b) + " = " + fmtNum(out.p) + " → " + fmtPct(out.p));
  } else if (key === "bf") {
    const l1 = prob01(inp.l1), l2 = prob01(inp.l2);
    if (l1 == null || l2 == null || l2 === 0) return miss("Escribe las dos verosimilitudes (la segunda mayor que 0).");
    const bf = l1 / l2;
    out.bf = bf;
    out.p = clamp01(l1 / (l1 + l2));
    const who = bf > 1.05 ? "favorece a la variante 1" : bf < 0.95 ? "favorece a la variante 2" : "no favorece claramente a ninguna";
    out.lines.push("BF = " + fmtNum(l1) + " / " + fmtNum(l2) + " = " + fmtNum(bf) + " → " + who + ". No es una prueba.");
    out.lines.push("Parte de la variante 1 = " + fmtNum(l1) + " / (" + fmtNum(l1) + " + " + fmtNum(l2) + ") = " + fmtNum(out.p));
  } else if (key === "escenarios") {
    const rows = String(inp.lista || "").split(/\n|;/).map((x) => x.trim()).filter(Boolean);
    const sc = [];
    for (const r of rows) {
      const [a, b] = r.split(/[,|\s]+/).map((x) => prob01(x));
      if (a == null || b == null) return miss("Cada línea lleva dos números entre 0 y 1, separados por coma.");
      sc.push([a, b]);
    }
    if (sc.length < 2) return miss("Escribe al menos 2 escenarios.");
    const sw = sc.reduce((s, x) => s + x[0], 0);
    if (sw <= 0) return miss("Las probabilidades de los escenarios suman 0.");
    const p = clamp01(sc.reduce((s, x) => s + (x[0] / sw) * x[1], 0));
    out.p = p;
    out.lines.push("Suma de probabilidades de escenarios = " + fmtNum(sw) + (Math.abs(sw - 1) > 1e-6 ? " (se normaliza para que sume 1)" : ""));
    out.lines.push("P ≈ " + sc.map((x) => fmtNum(x[1]) + "×" + fmtNum(x[0] / sw)).join(" + ") + " = " + fmtNum(p) + " → " + fmtPct(p));
    out.lines.push("Es una aproximación con los escenarios que escribiste, no una integral.");
  }
  out.ok = out.p != null || out.bf != null;
  return out;
}

/** Combina la probabilidad del camino con las fórmulas extra que Alfredo marcó "usar". Promedio simple, mostrado. */
export function combinedProbability(c) {
  const base = c.pathProb && c.pathProb.p != null ? c.pathProb.p : null;
  const used = [];
  for (const f of EXTRA_FORMULAS) {
    const inp = c.extras && c.extras[f.key];
    if (!inp || !inp.use) continue;
    const r = computeExtra(f.key, inp);
    if (r.ok && r.p != null) used.push({ title: f.title, p: r.p });
  }
  if (!used.length || base == null) return { used, p: null, text: "" };
  const vals = [base, ...used.map((u) => u.p)];
  const p = clamp01(vals.reduce((a, b) => a + b, 0) / vals.length);
  return { used, p, text: "P(combinada) = (" + vals.map(fmtNum).join(" + ") + ") / " + vals.length + " = " + fmtNum(p) + " → " + fmtPct(p) + "\nCambió el número por: " + used.map((u) => u.title).join(", ") + " (promedio simple con la P del camino)." };
}
