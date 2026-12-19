// Sala IA v3 — Motor de conversación continua entre agentes, con herramientas e imágenes.
import { generateCompletion } from "./api.js";
import { MODES, LENGTHS } from "./templates.js";
import { uid } from "./store.js";
import { toolsEnabled, extractTags, findSearchTag, webSearch, applyLocalTools, voteTally } from "./tools.js";

const WINDOW = 16; // mensajes recientes que se pasan completos
const IMAGE_CONTEXT = 14; // últimos N mensajes donde se buscan imágenes de Alfredo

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
        w += 4;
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

function messageLine(m) {
  let line = `${labelOf(m)}: ${m.text || ""}`;
  if (m.role === "user" && (m.image || m.imageDropped)) {
    line = `${labelOf(m)}: [📷 mandó una imagen${m.text ? " con el mensaje" : " sin texto"}]${m.text ? " " + m.text : ""}`;
  }
  if (m.role === "agent" && Array.isArray(m.tools) && m.tools.length) {
    const notes = m.tools.map((t) => (t.type === "buscar" ? `🔍 buscó "${t.query}"` : t.label) + (t.detail ? ": " + t.detail : ""));
    line += `\n   (${notes.join(" · ")})`;
  }
  return line;
}

function refreshLocalSummary(room) {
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
    .map((m) => `- ${m.role === "user" ? "Alfredo" : m.name}: ${String(m.text).replace(/\s+/g, " ").slice(0, 110)}${m.image ? " [📷 imagen]" : ""}`)
    .join("\n");
  room.summaryUpto = end;
}

/** Imágenes recientes de Alfredo (máx. 2) que todos los agentes deben ver. */
export function recentImages(room) {
  const recent = room.messages.slice(-IMAGE_CONTEXT).filter((m) => m.role === "user" && m.image);
  return recent.slice(-2);
}

function toolsInstructions(enabled) {
  if (!enabled) return "";
  return [
    "",
    "HERRAMIENTAS (opcionales, úsalas solo cuando de verdad ayuden; máximo una búsqueda por turno):",
    "- Para buscar un dato real, cifra, noticia o hecho: escribe [[BUSCAR: consulta corta]] AL PRINCIPIO de tu respuesta. Recibirás resultados reales y luego das tu intervención.",
    "- Para una cuenta exacta: [[CALC: expresión]] (ej. [[CALC: 1500 * 12]]).",
    "- Para dejar una conclusión o idea clave en la pizarra compartida: [[NOTA: idea breve]].",
    "- Para registrar tu postura en una votación: [[VOTO: opción]] (ej. [[VOTO: emprender]]).",
    "- Si el tema pide elegir entre opciones, si Alfredo pide votar, o si ya hay votos en la pizarra, registra tu postura con [[VOTO: opción]] usando una opción corta.",
    "Las etiquetas van tal cual entre dobles corchetes; no las expliques ni las menciones en el texto."
  ].join("\n");
}

export function buildPrompts(room, speaker) {
  const mode = MODES[room.mode] || MODES.libre;
  const len = LENGTHS[room.length] || LENGTHS.medio;
  const others = activeAgents(room).filter((a) => a.id !== speaker.id);
  const topic = (room.topic || "").trim() || "un tema libre";
  const tools = toolsEnabled();
  const imgs = recentImages(room);

  const systemPrompt = [
    `Eres ${speaker.name}${speaker.title ? " (\"" + speaker.title + "\")" : ""}, una persona ADULTA en una sala donde varias personas conversan en vivo.`,
    `Personalidad: ${speaker.personality || "Adulto conversador con opinión propia."}`,
    speaker.stance ? `Postura / enfoque: ${speaker.stance}` : "",
    `Tema de la sala: "${topic}".`,
    mode.instruction,
    others.length
      ? "Otros participantes: " + others.map((o) => `${o.name}${o.title ? " (" + o.title + ")" : ""}${o.stance ? " — " + o.stance : ""}`).join("; ") + ". También puede intervenir Alfredo, el humano que organiza la sala."
      : "También puede intervenir Alfredo, el humano que organiza la sala.",
    "",
    "CÓMO HABLAR (muy importante):",
    "1. Contesta DIRECTAMENTE a lo último que se dijo y llama por su nombre a quien habló antes.",
    "2. Engancha con un punto CONCRETO de esa persona (una frase, un ejemplo, una cifra que dijo) y reacciona: refútalo, matízalo, llévalo más lejos o pregúntale algo. Nada de respuestas genéricas.",
    "3. Aporta SIEMPRE algo nuevo: un argumento, ejemplo, dato, experiencia o ángulo que nadie haya dicho. Prohibido repetir ideas, ejemplos o frases anteriores.",
    "4. Suena humano: frases naturales, ritmo de plática real, sin frases de relleno tipo 'es un tema muy interesante' ni resúmenes de lo que dijeron otros.",
    "5. Mantente fiel a tu personaje, su carácter y su forma de hablar.",
    "6. Si Alfredo intervino o mandó una imagen, atiéndelo a él primero.",
    "7. No te alejes del tema principal por mucho tiempo.",
    "8. Escribe SOLO tu intervención: sin tu nombre al inicio, sin comillas, sin acotaciones, sin listas ni markdown.",
    "9. Español mexicano natural.",
    len.instruction,
    imgs.length ? "HAY IMÁGENES ADJUNTAS de Alfredo: míralas con atención y comenta cosas concretas que se ven en ellas (objetos, colores, texto, personas, detalles)." : "",
    toolsInstructions(tools),
    "Todos los personajes son adultos."
  ]
    .filter((l) => l !== "")
    .join("\n");

  refreshLocalSummary(room);
  const recent = room.messages.slice(-WINDOW);
  const transcript = recent.map(messageLine).join("\n\n");
  const lastContent = lastContentMessage(room);

  const parts = [`Tema: "${topic}".`];
  if (room.summary) parts.push("Resumen de lo que se dijo antes (no lo repitas):\n" + room.summary);
  const board = room.board || [];
  if (board.length) {
    parts.push("📝 Pizarra compartida:\n" + board.slice(-6).map((n) => `- ${n.text} (${n.by})`).join("\n"));
  }
  const tally = voteTally(room);
  if (tally.length) {
    parts.push("🗳️ Votos hasta ahora: " + tally.map((t) => `${t.option}: ${t.voters.length}`).join(" · "));
  }
  if (transcript) parts.push("Últimos mensajes de la conversación:\n\n" + transcript);
  else parts.push("La conversación apenas empieza. Abre tú el tema con tu punto de vista y, si quieres, pregúntale algo a otro participante.");

  if (imgs.length) {
    parts.push(
      imgs.length === 1
        ? "📷 Alfredo mandó una imagen (adjunta). Obsérvala y habla de lo que ves en ella."
        : `📷 Alfredo mandó ${imgs.length} imágenes (adjuntas, en orden). Obsérvalas y habla de lo que ves en ellas.`
    );
  }

  let cue;
  if (lastContent && lastContent.role === "user") {
    cue = lastContent.image
      ? `Alfredo acaba de mandar una imagen${lastContent.text ? ` y dijo: "${lastContent.text}"` : ""}. Reacciona a la imagen y a lo que dijo.`
      : `Alfredo acaba de meter cuchara: "${lastContent.text}". Respóndele a Alfredo primero y conecta con el tema.`;
  } else if (lastContent && lastContent.role === "agent" && lastContent.agentId === speaker.id) {
    cue = "Te toca hablar otra vez. Continúa la conversación aportando algo nuevo.";
  } else if (lastContent) {
    cue = `El último en hablar fue ${lastContent.name}. Respóndele directamente por su nombre, retomando algo concreto que dijo.`;
  } else {
    cue = "Abre la conversación.";
  }
  parts.push(`${cue}\n\nAhora te toca hablar a ti, ${speaker.name}. Escribe solo tu intervención.`);

  return { systemPrompt, userPrompt: parts.join("\n\n"), maxTokens: len.maxTokens, images: imgs.map((m) => m.image) };
}

function tidyReply(text, speaker, room) {
  let t = String(text || "").trim();
  const names = [speaker.name, ...room.agents.map((a) => a.name)].map(escapeRe);
  const re = new RegExp("^\\s*(?:\\*\\*)?(?:" + names.join("|") + ")(?:\\*\\*)?\\s*[:：\\-–]\\s*", "i");
  t = t.replace(re, "");
  t = t.replace(/^\*\*(.*)\*\*$/s, "$1");
  if (/^["“].*["”]$/s.test(t)) t = t.slice(1, -1).trim();
  return t.trim();
}

/** Ejecuta un turno del agente indicado. Devuelve el mensaje creado. */
export async function runAgentTurn(room, speaker, signal, onStatus = null) {
  const { systemPrompt, userPrompt, maxTokens, images } = buildPrompts(room, speaker);
  const tools = toolsEnabled();
  let res = await generateCompletion({ systemPrompt, userPrompt, maxTokens, temperature: 0.95, signal, images });
  let text = res.text;
  const toolChips = [];

  // Búsqueda: máximo una por turno, seguida de una segunda pasada con los resultados reales
  const query = tools ? findSearchTag(text) : null;
  if (query) {
    if (onStatus) onStatus(`🔍 ${speaker.name} está buscando: "${query.slice(0, 60)}"…`);
    let found;
    try {
      found = await webSearch(query, signal);
    } catch (e) {
      if (e?.name === "AbortError") throw e;
      found = { ok: false, text: "No se pudo buscar.", source: "" };
    }
    toolChips.push({
      type: "buscar",
      query,
      label: `🔍 Buscó: "${query}"` + (found.source ? ` · ${found.source}` : ""),
      detail: found.ok ? found.text.slice(0, 700) : "Sin resultados",
      sources: found.sources || []
    });
    const draft = extractTags(text).clean;
    const secondPrompt =
      userPrompt +
      `\n\n[RESULTADOS DE TU BÚSQUEDA "${query}" — ${found.source || "sin fuente"}]\n${found.text}\n\n` +
      (draft ? `Tu borrador era:\n${draft}\n\n` : "") +
      `Ahora escribe tu intervención final como ${speaker.name}, usando estos resultados si sirven (puedes citar el dato con naturalidad). No vuelvas a buscar ni escribas la etiqueta BUSCAR.`;
    try {
      const res2 = await generateCompletion({ systemPrompt, userPrompt: secondPrompt, maxTokens, temperature: 0.9, signal, images });
      text = res2.text;
      res = { ...res2, latencyMs: res.latencyMs + res2.latencyMs };
    } catch (e) {
      if (e?.name === "AbortError") throw e;
      text = draft; // si falla la segunda pasada, usa el borrador sin etiquetas
    }
  }

  const applied = applyLocalTools(room, speaker, tidyReply(text, speaker, room), tools);
  let finalText = applied.text;
  // quitar cualquier BUSCAR sobrante
  finalText = extractTags(finalText).clean;
  const msg = {
    id: uid("m"),
    role: "agent",
    agentId: speaker.id,
    name: speaker.name,
    emoji: speaker.emoji,
    color: speaker.color,
    text: finalText || (toolChips.length || applied.tools.length ? "(usó una herramienta)" : "(se quedó pensando y no dijo nada)"),
    tools: [...toolChips, ...applied.tools],
    badge: `${res.keyLabel} · ${(res.latencyMs / 1000).toFixed(1)}s${images.length ? " · 👁️" : ""}`,
    model: res.model,
    at: Date.now()
  };
  return msg;
}
