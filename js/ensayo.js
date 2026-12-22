// Sala IA v4.5 — 🎭 El Ensayo: Alfredo escribe algo que está por hacer en la vida real
// (mandar un mensaje a un cliente, ofrecer un precio, ofrecer edición de fotos...) y unos personajes
// lo ensayan con él: 🧐 cliente exigente, 💸 el que dice "está caro" y 🙌 el interesado.
// Al final: las objeciones que debe esperar y una mejor forma de decirlo o hacerlo, basadas en el ensayo.
// Sin llaves no se rompe: muestra un aviso claro y hace un ensayo local marcado como "sin IA".
import { generateCompletion, countConfiguredKeys } from "./api.js";
import { uid } from "./store.js";

export const ENSAYO_ROLES = [
  { key: "exigente", name: "Cliente exigente", emoji: "🧐", color: "#f59e0b",
    persona: "Eres un cliente exigente y desconfiado. Pides detalles, comparas, quieres garantías y calidad, haces preguntas incómodas pero educadas." },
  { key: "caro", name: "El que dice que está caro", emoji: "💸", color: "#ef4444",
    persona: "Eres alguien que siente que es caro, que quiere descuento o que dice que lo consigue más barato en otro lado. No eres grosero, pero sí regateas." },
  { key: "interesado", name: "El interesado", emoji: "🙌", color: "#22c55e",
    persona: "Eres alguien interesado de verdad. Te late la propuesta, pero todavía tienes una duda o condición antes de decir que sí." }
];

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

/** Un personaje contesta en el ensayo. Si no hay llaves o falla la IA, usa una respuesta local marcada. */
export async function actorReply(ensayo, role, signal = null) {
  const local = () => localActorReply(ensayo, role);
  if (!hasKeys()) return { text: local(), method: "local" };
  try {
    const systemPrompt = [
      `Estás en un ENSAYO. Alfredo está practicando algo que va a hacer o decir en la vida real.`,
      `Tú interpretas a: ${role.name}. ${role.persona}`,
      "Contesta como esa persona le contestaría a Alfredo, en español mexicano informal, corto (1 a 3 frases), natural, como en WhatsApp.",
      "Reacciona SOLO a lo que Alfredo escribió. No inventes datos presentados como reales (precios de mercado, nombres, cifras). Si mencionas un precio, que sea solo como opinión del personaje, no como dato.",
      "No des consejos a Alfredo: tú eres la otra persona. No escribas tu nombre al inicio.",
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
  if (role.key === "exigente") {
    return `(sin IA) Va, pero antes explícame bien: ¿qué incluye exactamente, cuánto tardas y qué pasa si no me gusta el resultado? Lo de "${plan}" suena bien, pero quiero ver ejemplos.`;
  }
  if (role.key === "caro") {
    return `(sin IA) Uy, ¿y no me lo dejas más barato? Por ahí me dijeron que lo hacen más económico. ¿Qué me das tú que no me den ellos?`;
  }
  return `(sin IA) Me interesa. ¿Cómo le hacemos para empezar y cuándo me lo tendrías? Si me explicas bien, le entro.`;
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

/** Cierre del ensayo: objeciones esperadas + una mejor forma de decirlo/hacerlo. */
export async function closeEnsayo(ensayo, signal = null) {
  if (hasKeys()) {
    try {
      const systemPrompt = [
        "Eres el coach de un ENSAYO que Alfredo hizo antes de hacer algo en la vida real.",
        "Lee el ensayo y devuelve:",
        "1) objeciones: de 2 a 4 objeciones o dudas que Alfredo debería esperar, sacadas de lo que dijeron los personajes en el ensayo (frases cortas).",
        "2) mejorForma: UNA mejor forma de decir o hacer lo que Alfredo ensayó, escrita tal cual la podría mandar o decir él, en español mexicano informal.",
        "Usa solo lo que pasó en el ensayo. PROHIBIDO inventar datos presentados como reales (precios, cifras, nombres, garantías que Alfredo no mencionó).",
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
        "🧐 Que te pidan detalles, ejemplos y garantías antes de aceptar.",
        "💸 Que te digan que está caro o que en otro lado es más barato.",
        "🙌 Que alguien interesado todavía pregunte cómo empezar y cuándo lo tendría."
      ];
  const plan = clean(ensayo.plan, 700);
  const mejorForma = [
    "(sin IA, es una plantilla general, no una opinión sobre tu caso)",
    "Lo que ensayaste: " + plan,
    "",
    "Prueba decirlo así, en este orden:",
    "1. Saluda corto y di qué ofreces en una frase.",
    "2. Di qué incluye y en cuánto tiempo lo entregas.",
    "3. Di tu precio claro, sin disculparte.",
    "4. Cierra con una pregunta fácil de contestar, por ejemplo: ¿te lo aparto para hoy?"
  ].join("\n");
  return { objeciones, mejorForma };
}

export function newEnsayo(plan) {
  return {
    id: uid("ens"),
    plan: clean(plan, 1500),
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
    lines.push(``, `⚠️ Objeciones que esperar:`);
    e.objeciones.forEach((o) => lines.push(`• ${o}`));
  }
  if (e.mejorForma) lines.push(``, `✨ Mejor forma de decirlo o hacerlo:`, e.mejorForma);
  return lines.join("\n");
}
