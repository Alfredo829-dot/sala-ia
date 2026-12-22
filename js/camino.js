// Sala IA v4.6 — 🧭 El Camino: Alfredo pone una META y en qué PUNTO está.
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

/** Probabilidad del camino = producto de las probabilidades de los pasos que quedaron. */
export function pathProbability(c) {
  const steps = (c.nodes || []).slice(1);
  if (!steps.length) return { p: null, text: "P(camino) = — (todavía no hay pasos)" };
  const ps = steps.map((n) => scoreChances(c.factors, n.chances).p);
  if (ps.some((x) => x == null)) return { p: null, text: "P(camino) = — (la suma de pesos es 0)" };
  const p = ps.reduce((a, b) => a * b, 1);
  return { p, text: "P(camino) = " + ps.map(fmtNum).join(" × ") + " = " + fmtNum(p) + " → " + fmtPct(p) };
}

/** Recalcula con los factores actuales (incluye lo que Alfredo editó). */
export function recalcCamino(c) {
  if (!Array.isArray(c.factors)) c.factors = [];
  for (const n of c.nodes || []) {
    if (n.origin === "inicio") continue;
    n.chances = normChances(n.chances, c);
    n.p = scoreChances(c.factors, n.chances).p;
  }
  for (const e of c.log || []) {
    if (e.kind === "advance" || e.kind === "pick") {
      e.chances = normChances(e.chances, c);
      e.score = scoreChances(c.factors, e.chances);
    }
    if (e.kind === "variants") {
      for (const v of e.variants || []) {
        v.chances = normChances(v.chances, c);
        v.score = scoreChances(c.factors, v.chances);
      }
      e.bestNow = pickBestVariant(e.variants || []);
    }
  }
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

/** Propone el siguiente paso desde el punto actual de la ruta. */
async function nextStep(c, signal) {
  const idx = c.nodes.length - 1;
  const sys = BASE_SYS + "\n" + [
    "Propón UN solo siguiente paso concreto desde donde va la ruta ahorita, que acerque a la meta.",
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
  for (const v of variants) v.score = scoreChances(c.factors, v.chances);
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
      if (estado === "avanza" && clean(j.paso)) {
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
  if (c.pathProb) L.push("", c.pathProb.text);
  L.push(PROB_LABEL);
  L.push("", "Avances: " + c.advances + "/" + MAX_ADVANCES + " · Regresos: " + c.backtracks + "/" + MAX_BACKTRACKS);
  L.push("(Es un plan, no hechos verificados.)");
  return L.join("\n");
}
