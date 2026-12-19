// Sala IA — Motor de conversación continua entre agentes.
import { generateCompletion } from "./api.js";
import { MODES, LENGTHS } from "./templates.js";
import { uid } from "./store.js";

const WINDOW = 16; // mensajes recientes que se pasan completos

export function activeAgents(room) {
  return room.agents.filter((a) => !a.muted);
}

function lastAgentMessage(room) {
  for (let i = room.messages.length - 1; i >= 0; i--) {
    if (room.messages[i].role === "agent") return room.messages[i];
  }
  return null;
}

function lastContentMessage(room) {
  for (let i = room.messages.length - 1; i >= 0; i--) {
    if (room.messages[i].role !== "system") return room.messages[i];
  }
  return null;
}

/** Decide quién habla. forcedId = "👆 Darle la palabra". */
export function pickNextSpeaker(room, forcedId = null) {
  const act = activeAgents(room);
  if (act.length === 0) return null;
  if (forcedId) {
    const f = act.find((a) => a.id === forcedId);
    if (f) return f;
  }
  const last = lastAgentMessage(room);
  if (room.order === "dynamic") {
    // Variedad natural: nadie habla dos veces seguidas; favorece al que lleva más tiempo sin hablar
    // y a quien fue mencionado por su nombre en el último mensaje.
    const candidates = act.length > 1 && last ? act.filter((a) => a.id !== last.agentId) : act;
    const lastContent = lastContentMessage(room);
    const weights = candidates.map((a) => {
      let sinceSpoke = 0;
      for (let i = room.messages.length - 1; i >= 0; i--) {
        if (room.messages[i].role === "agent" && room.messages[i].agentId === a.id) break;
        sinceSpoke++;
      }
      let w = 1 + Math.min(sinceSpoke, 12) * 0.6 + Math.random() * 2.5;
      if (lastContent && lastContent.agentId !== a.id && new RegExp("\\b" + escapeRe(a.name) + "\\b", "i").test(lastContent.text || "")) {
        w += 4; // si lo mencionaron, es natural que conteste
      }
      return w;
    });
    const total = weights.reduce((s, w) => s + w, 0);
    let r = Math.random() * total;
    for (let i = 0; i < candidates.length; i++) {
      r -= weights[i];
      if (r <= 0) return candidates[i];
    }
    return candidates[candidates.length - 1];
  }
  // Por turnos (round-robin) sobre los agentes activos, siguiendo al último que habló
  if (last) {
    const idx = act.findIndex((a) => a.id === last.agentId);
    if (idx >= 0) return act[(idx + 1) % act.length];
  }
  return act[room.rrIndex % act.length];
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function labelOf(m) {
  if (m.role === "user") return "Alfredo (el humano que organiza la sala)";
  if (m.role === "system") return "[Sala]";
  return m.name;
}

function refreshLocalSummary(room) {
  // Resumen local (sin gastar API): junta lo que dijo cada quien antes de la ventana reciente.
  const end = Math.max(0, room.messages.length - WINDOW);
  if (end <= 0) {
    room.summary = "";
    room.summaryUpto = 0;
    return;
  }
  if (room.summaryUpto === end && room.summary) return;
  const older = room.messages.slice(0, end).filter((m) => m.role !== "system");
  const picked = older.length > 30 ? older.filter((_, i) => i % Math.ceil(older.length / 30) === 0) : older;
  room.summary = picked
    .map((m) => `- ${m.role === "user" ? "Alfredo" : m.name}: ${String(m.text).replace(/\s+/g, " ").slice(0, 110)}`)
    .join("\n");
  room.summaryUpto = end;
}

export function buildPrompts(room, speaker) {
  const mode = MODES[room.mode] || MODES.libre;
  const len = LENGTHS[room.length] || LENGTHS.medio;
  const others = activeAgents(room).filter((a) => a.id !== speaker.id);
  const topic = (room.topic || "").trim() || "un tema libre";

  const systemPrompt = [
    `Eres ${speaker.name}${speaker.title ? " (\"" + speaker.title + "\")" : ""}, un personaje ADULTO dentro de una sala de conversación entre varias inteligencias artificiales.`,
    `Personalidad: ${speaker.personality || "Adulto conversador con opinión propia."}`,
    speaker.stance ? `Postura / enfoque: ${speaker.stance}` : "",
    `Tema de la sala: "${topic}".`,
    mode.instruction,
    others.length
      ? "Otros participantes: " + others.map((o) => `${o.name}${o.title ? " (" + o.title + ")" : ""}${o.stance ? " — " + o.stance : ""}`).join("; ") + ". También puede intervenir Alfredo, el humano que organiza la sala."
      : "También puede intervenir Alfredo, el humano que organiza la sala.",
    "",
    "REGLAS DE LA CONVERSACIÓN:",
    "1. Responde DIRECTAMENTE a lo último que se dijo, llamando por su nombre a quien habló antes (por ejemplo: 'Mira, Sofía, ...').",
    "2. Reacciona de verdad: puedes estar de acuerdo, llevar la contra, construir sobre la idea, contar algo breve o hacerle una pregunta a alguien por su nombre.",
    "3. NO repitas ideas, ejemplos ni frases que ya se dijeron en la conversación. Aporta algo nuevo cada vez.",
    "4. Mantente en tu personaje y en tu forma de hablar durante toda la conversación.",
    "5. Si Alfredo metió cuchara (intervino), respóndele a él primero y toma en cuenta lo que dijo.",
    "6. No te salgas del tema principal por mucho tiempo.",
    "7. Escribe SOLO tu intervención: sin poner tu nombre al inicio, sin comillas, sin acotaciones, sin listas, sin markdown, sin emojis de más.",
    "8. Habla en español mexicano natural.",
    len.instruction,
    "Todos los personajes son adultos."
  ]
    .filter((l) => l !== "")
    .join("\n");

  refreshLocalSummary(room);
  const recent = room.messages.slice(-WINDOW);
  const transcript = recent.map((m) => `${labelOf(m)}: ${m.text}`).join("\n\n");
  const lastContent = lastContentMessage(room);

  const parts = [`Tema: "${topic}".`];
  if (room.summary) {
    parts.push("Resumen de lo que se dijo antes (no lo repitas):\n" + room.summary);
  }
  if (transcript) {
    parts.push("Últimos mensajes de la conversación:\n\n" + transcript);
  } else {
    parts.push("La conversación apenas empieza. Abre tú el tema con tu punto de vista y, si quieres, pregúntale algo a otro participante.");
  }

  let cue;
  if (lastContent && lastContent.role === "user") {
    cue = `Alfredo acaba de meter cuchara: "${lastContent.text}". Respóndele a Alfredo y conecta con el tema.`;
  } else if (lastContent && lastContent.role === "agent" && lastContent.agentId === speaker.id) {
    cue = "Te toca hablar otra vez. Continúa la conversación aportando algo nuevo.";
  } else if (lastContent) {
    cue = `El último en hablar fue ${lastContent.name}. Respóndele directamente por su nombre.`;
  } else {
    cue = "Abre la conversación.";
  }
  parts.push(`${cue}\n\nAhora te toca hablar a ti, ${speaker.name}. Escribe solo tu intervención.`);

  return { systemPrompt, userPrompt: parts.join("\n\n"), maxTokens: len.maxTokens };
}

function tidyReply(text, speaker, room) {
  let t = String(text || "").trim();
  // Quitar "Nombre:" al inicio si el modelo lo puso
  const names = [speaker.name, ...room.agents.map((a) => a.name)].map(escapeRe);
  const re = new RegExp("^\\s*(?:\\*\\*)?(?:" + names.join("|") + ")(?:\\*\\*)?\\s*[:：\\-–]\\s*", "i");
  t = t.replace(re, "");
  t = t.replace(/^\*\*(.*)\*\*$/s, "$1");
  if (/^["“].*["”]$/s.test(t)) t = t.slice(1, -1).trim();
  return t.trim();
}

/** Ejecuta un turno del agente indicado. Devuelve el mensaje creado. */
export async function runAgentTurn(room, speaker, signal) {
  const { systemPrompt, userPrompt, maxTokens } = buildPrompts(room, speaker);
  const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens, temperature: 0.95, signal });
  const text = tidyReply(res.text, speaker, room);
  const msg = {
    id: uid("m"),
    role: "agent",
    agentId: speaker.id,
    name: speaker.name,
    emoji: speaker.emoji,
    color: speaker.color,
    text: text || "(se quedó pensando y no dijo nada)",
    badge: `${res.keyLabel} · ${(res.latencyMs / 1000).toFixed(1)}s`,
    model: res.model,
    at: Date.now()
  };
  return msg;
}
