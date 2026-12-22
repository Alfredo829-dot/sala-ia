// Sala IA v4.5 — 🎭 El Ensayo: Alfredo escribe CUALQUIER cosa que está por hacer o decir en la vida real
// (plática con la familia, una canción, un juego, una idea de negocio, un mensaje, un plan, un desacuerdo...)
// y tres personajes que le quedan a ESE tema lo ensayan con él.
// Al final: qué podría salir mal o qué le podrían rebatir, y una mejor forma de manejarlo, según el tema.
// Sin llaves no se rompe: muestra un aviso claro y hace un ensayo local marcado como "sin IA".
import { generateCompletion, countConfiguredKeys } from "./api.js";
import { uid } from "./store.js";

// Personajes genéricos que sirven para cualquier tema (se usan sin llaves o si la IA no escoge el reparto).
export const GENERIC_ROLES = [
  { key: "dudas", name: "El que pone peros", emoji: "🧐", color: "#f59e0b",
    persona: "Eres alguien que pone peros y hace preguntas incómodas. Buscas huecos, dudas y detalles que no cuadran, sin ser grosero." },
  { key: "contra", name: "El que está en contra", emoji: "🙅", color: "#ef4444",
    persona: "Eres alguien que no está de acuerdo o se resiste. Dices por qué no te late o por qué crees que no va a funcionar, directo pero sin insultar." },
  { key: "favor", name: "El que está de tu lado", emoji: "🙌", color: "#22c55e",
    persona: "Eres alguien que apoya la idea, pero todavía tienes una duda, condición o sugerencia antes de estar convencido del todo." }
];
export const ENSAYO_ROLES = GENERIC_ROLES;

const PALETTE = ["#f59e0b", "#ef4444", "#22c55e"];

const LIMITS = "LÍMITES OBLIGATORIOS (nunca se cruzan): nada que involucre menores; nada sin consentimiento; nada de daño grave real ni actos ilegales. Si lo que Alfredo ensaya cruza esos límites, dilo en una frase y no sigas el ensayo.";

function clean(v, max = 600) {
  return String(v || "").replace(/\r/g, "").trim().slice(0, max);
}

function oneLine(v, max = 300) {
  return String(v || "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function ensureEnsayos(state) {
  if (!Array.isArray(state.ensayos)) state.ensayos = [];
  return state.ensayos;
}

export function getEnsayo(state, id) {
  return ensureEnsayos(state).find((e) => e.id === id) || null;
}

export function hasKeys() {
  try { return countConfiguredKeys().total > 0; } catch { return false; }
}

function stripSpeakerPrefix(text, name) {
  let t = String(text || "").trim();
  const re = new RegExp("^\\s*" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*[:：-]\\s*", "i");
  t = t.replace(re, "");
  t = t.replace(/^["“”]+|["“”]+$/g, "").trim();
  return t;
}

function transcriptOf(ensayo) {
  const lines = [`Alfredo (lo que va a hacer o decir): ${clean(ensayo.plan, 1500)}`];
  for (const t of ensayo.turns || []) {
    if (t.role === "user") lines.push(`Alfredo responde: ${clean(t.text, 800)}`);
    else lines.push(`${t.name}: ${clean(t.text, 800)}`);
  }
  return lines.join("\n");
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

/** Escoge 3 personajes que le queden al tema de Alfredo. Sin llaves usa personajes genéricos para cualquier tema. */
export async function castRoles(plan, signal = null) {
  const generic = () => ({ roles: GENERIC_ROLES.map((r) => ({ ...r })), method: "local" });
  if (!hasKeys()) return generic();
  try {
    const systemPrompt = [
      "Alfredo va a ENSAYAR algo que hará o dirá en la vida real. El tema puede ser CUALQUIERA: una plática con la familia o la pareja, una canción, un juego, una idea de negocio, un mensaje, un plan, un desacuerdo, una venta, lo que sea.",
      "Escoge exactamente 3 personajes que tenga sentido que Alfredo enfrente en ESE tema (personas, público, jueces, compañeros, familia, rivales, etc.). No asumas que es un cliente o una venta si el tema no lo es.",
      "Uno debe ser exigente o poner peros, otro debe estar en contra o ser difícil, y otro debe estar interesado o de su lado pero con una duda.",
      "No uses nombres de personas reales ni famosos; usa roles (ej. 'Mi mamá', 'El público', 'Un compañero del equipo').",
      LIMITS,
      'Devuelve ÚNICAMENTE un JSON válido: {"personajes":[{"nombre":"...","emoji":"...","persona":"..."},{"nombre":"...","emoji":"...","persona":"..."},{"nombre":"...","emoji":"...","persona":"..."}]}',
      "'persona' es una frase corta que dice cómo piensa y reacciona ese personaje."
    ].join("\n");
    const userPrompt = `Lo que Alfredo va a ensayar:\n${clean(plan, 1500)}\n\nDevuelve solo el JSON del reparto:`;
    const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens: 400, temperature: 0.6, signal });
    const parsed = parseJsonObject(res.text);
    const arr = parsed && Array.isArray(parsed.personajes) ? parsed.personajes : [];
    const roles = arr
      .filter((p) => p && typeof p.nombre === "string" && p.nombre.trim())
      .slice(0, 3)
      .map((p, i) => ({
        key: "p" + i,
        name: oneLine(p.nombre, 40),
        emoji: oneLine(p.emoji, 4) || GENERIC_ROLES[i].emoji,
        color: PALETTE[i],
        persona: oneLine(p.persona, 260) || GENERIC_ROLES[i].persona
      }));
    if (roles.length === 3) return { roles, method: "llm" };
  } catch {
    // reparto genérico
  }
  return generic();
}

/** Un personaje contesta en el ensayo. Si no hay llaves o falla la IA, usa una respuesta local marcada. */
export async function actorReply(ensayo, role, signal = null) {
  const local = () => localActorReply(ensayo, role);
  if (!hasKeys()) return { text: local(), method: "local" };
  try {
    const systemPrompt = [
      `Estás en un ENSAYO. Alfredo está practicando algo que va a hacer o decir en la vida real. El tema puede ser cualquiera.`,
      `Tú interpretas a: ${role.name}. ${role.persona}`,
      "Contesta como ese personaje reaccionaría a lo que Alfredo escribió o hizo, en español mexicano informal, corto (1 a 3 frases), natural.",
      "Reacciona SOLO a lo que Alfredo escribió y al tema. No inventes datos presentados como reales (cifras, nombres, precios, hechos). Si das una opinión, que se note que es opinión del personaje.",
      "No des consejos a Alfredo: tú eres el otro personaje. No escribas tu nombre al inicio.",
      LIMITS
    ].join("\n");
    const userPrompt = `ENSAYO HASTA AHORA:\n${transcriptOf(ensayo)}\n\nAhora contesta tú como ${role.name}:`;
    const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens: 220, temperature: 0.9, signal });
    const text = clean(stripSpeakerPrefix(res.text, role.name), 700);
    if (text.length >= 2) return { text, method: "llm" };
  } catch {
    // cae al ensayo local
  }
  return { text: local(), method: "local" };
}

function localActorReply(ensayo, role) {
  const plan = oneLine(ensayo.plan, 90);
  const k = role.key;
  if (k === "dudas" || k === "p0") {
    return `(sin IA) A ver, explícame bien lo de "${plan}": ¿por qué así, qué esperas que pase y qué haces si no sale como dices?`;
  }
  if (k === "contra" || k === "p1") {
    return `(sin IA) La neta no me late del todo. Yo lo haría diferente, y creo que te puede salir mal si no piensas en lo que van a decir los demás.`;
  }
  return `(sin IA) Me late la idea, pero antes dime: ¿cómo le vas a hacer y qué sigue después? Si me lo explicas bien, te apoyo.`;
}

/** Cierre del ensayo: qué podría salir mal / qué le podrían rebatir + una mejor forma de manejarlo. */
export async function closeEnsayo(ensayo, signal = null) {
  if (hasKeys()) {
    try {
      const systemPrompt = [
        "Eres quien revisa un ENSAYO que Alfredo hizo antes de hacer o decir algo en la vida real. El tema puede ser cualquiera.",
        "Lee el ensayo y devuelve:",
        "1) objeciones: de 2 a 4 cosas que podrían salir mal o que le podrían rebatir a Alfredo, sacadas de lo que dijeron los personajes en el ensayo, adaptadas al tema (frases cortas).",
        "2) mejorForma: UNA mejor forma de decir, hacer o manejar lo que Alfredo ensayó, adaptada al tema, en español mexicano informal. Si es algo que se dice o se escribe, escríbelo tal cual lo podría decir o mandar él.",
        "Usa solo lo que pasó en el ensayo. PROHIBIDO inventar datos presentados como reales (cifras, nombres, precios, hechos que Alfredo no mencionó).",
        LIMITS,
        'Devuelve ÚNICAMENTE un JSON válido: {"objeciones":["...","..."],"mejorForma":"..."}'
      ].join("\n");
      const userPrompt = `ENSAYO COMPLETO:\n${transcriptOf(ensayo)}\n\nDevuelve solo el JSON del cierre:`;
      const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens: 600, temperature: 0.4, signal });
      const parsed = parseJsonObject(res.text);
      if (parsed && Array.isArray(parsed.objeciones) && typeof parsed.mejorForma === "string" && parsed.mejorForma.trim()) {
        const obj = parsed.objeciones.map((o) => oneLine(o, 240)).filter(Boolean).slice(0, 4);
        if (obj.length) return { objeciones: obj, mejorForma: clean(parsed.mejorForma, 900), method: "llm" };
      }
    } catch {
      // cae al cierre local
    }
  }
  return { ...localClose(ensayo), method: "local" };
}

function localClose(ensayo) {
  const actorTurns = (ensayo.turns || []).filter((t) => t.role === "actor");
  const objeciones = actorTurns.length
    ? actorTurns.map((t) => oneLine(`${t.emoji} ${t.name}: ${String(t.text).replace(/^\(sin IA\)\s*/, "")}`, 240)).slice(0, 4)
    : [
        "🧐 Que te pongan peros y te pidan explicar mejor.",
        "🙅 Que alguien esté en contra o no le late.",
        "🙌 Que alguien que te apoya todavía tenga una duda."
      ];
  const plan = clean(ensayo.plan, 700);
  const mejorForma = [
    "(sin IA, es una plantilla general para cualquier tema, no una opinión sobre tu caso)",
    "Lo que ensayaste: " + plan,
    "",
    "Prueba manejarlo así, en este orden:",
    "1. Di o haz lo principal en una frase clara, sin rodeos.",
    "2. Explica el porqué con algo concreto que tú ya sepas.",
    "3. Adelántate al pero más fuerte que salió en el ensayo y respóndelo tú primero.",
    "4. Cierra con una pregunta o un siguiente paso fácil para la otra parte."
  ].join("\n");
  return { objeciones, mejorForma };
}

export function newEnsayo(plan) {
  return {
    id: uid("ens"),
    plan: clean(plan, 1500),
    roles: [],
    turns: [],
    objeciones: [],
    mejorForma: "",
    status: "ensayando",
    method: "llm",
    createdAt: Date.now(),
    finishedAt: null
  };
}

export function ensayoToText(e) {
  const lines = [`🎭 El Ensayo — Sala IA`, ``, `✍️ Lo que voy a hacer o decir:`, e.plan || "", ``];
  for (const t of e.turns || []) {
    lines.push(t.role === "user" ? `🙋 Alfredo: ${t.text}` : `${t.emoji} ${t.name}: ${t.text}`);
  }
  if ((e.objeciones || []).length) {
    lines.push(``, `⚠️ Qué podría salir mal o qué me podrían rebatir:`);
    e.objeciones.forEach((o) => lines.push(`• ${o}`));
  }
  if (e.mejorForma) lines.push(``, `✨ Mejor forma de manejarlo:`, e.mejorForma);
  return lines.join("\n");
}
