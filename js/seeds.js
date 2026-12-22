// Sala IA v4.4 — 🌱 La Semilla: destila conversaciones en semillas encadenables, evolutivas y plantables.
// Extrae SOLO de lo que realmente se dijo en la sala (prohibido inventar datos, nombres o cifras).
import { generateCompletion, countConfiguredKeys } from "./api.js";
import { uid } from "./store.js";

const STOPWORDS = new Set([
  "de", "la", "que", "el", "en", "y", "a", "los", "del", "se", "las", "por", "un", "para",
  "con", "no", "una", "su", "al", "lo", "como", "mas", "pero", "sus", "le", "ya", "o",
  "este", "si", "porque", "esta", "entre", "cuando", "muy", "sin", "sobre", "tambien",
  "me", "hasta", "hay", "donde", "quien", "desde", "todo", "nos", "durante", "todos",
  "uno", "les", "ni", "contra", "otros", "ese", "eso", "ante", "ellos", "e", "esto",
  "mi", "antes", "algunos", "que", "unos", "yo", "otro", "otras", "otra", "el", "tanto",
  "esa", "estos", "mucho", "quienes", "nada", "muchos", "cual", "poco", "ella", "estar",
  "tema", "sala", "cosa", "cosas", "algo", "aqui", "asi", "solo", "bien", "hacer"
]);

function normText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function keyTokens(s) {
  return new Set(
    normText(s)
      .split(" ")
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
  );
}

export function topicSimilarity(a, b) {
  const ta = keyTokens(a);
  const tb = keyTokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  const union = ta.size + tb.size - inter;
  const jaccard = union ? inter / union : 0;
  const overlap = inter / Math.min(ta.size, tb.size);
  return Math.max(jaccard, overlap * 0.85);
}

function cleanField(v, max = 360) {
  return String(v || "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function ensureSeeds(state) {
  if (!Array.isArray(state.seeds)) state.seeds = [];
  return state.seeds;
}

export function getSeedById(state, id) {
  return ensureSeeds(state).find((s) => s.id === id) || null;
}

export function getChainVersions(state, chainId) {
  return ensureSeeds(state)
    .filter((s) => s.chainId === chainId)
    .sort((a, b) => (a.version || 1) - (b.version || 1));
}

export function getSeedChains(state) {
  const map = new Map();
  for (const s of ensureSeeds(state)) {
    const cid = s.chainId || s.id;
    if (!map.has(cid)) map.set(cid, []);
    map.get(cid).push(s);
  }
  const chains = [];
  for (const [chainId, list] of map.entries()) {
    list.sort((a, b) => (a.version || 1) - (b.version || 1));
    const latest = list[list.length - 1];
    chains.push({ chainId, latest, versions: list });
  }
  return chains.sort((a, b) => (b.latest.createdAt || 0) - (a.latest.createdAt || 0));
}

/** Busca si existe una semilla previa del mismo tema (o la semilla ya plantada en la sala). */
export function findMatchingSeed(state, topic, plantedSeed = null) {
  const seeds = ensureSeeds(state);
  if (!seeds.length) return null;
  if (plantedSeed && plantedSeed.chainId) {
    const vers = getChainVersions(state, plantedSeed.chainId);
    if (vers.length) return vers[vers.length - 1];
  }
  if (plantedSeed && plantedSeed.seedId) {
    const exact = getSeedById(state, plantedSeed.seedId);
    if (exact) {
      const vers = getChainVersions(state, exact.chainId);
      return vers.length ? vers[vers.length - 1] : exact;
    }
  }
  const q = String(topic || "").trim();
  if (q.length < 3) return null;
  let best = null;
  let bestScore = 0;
  for (const ch of getSeedChains(state)) {
    const s = ch.latest;
    const score = Math.max(
      topicSimilarity(q, s.topic || ""),
      topicSimilarity(q, (s.topic || "") + " " + (s.ideaFuerte || "")) * 0.85
    );
    if (score >= 0.45 && score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

export function realMessagesOf(room) {
  return (room?.messages || []).filter(
    (m) => (m.role === "agent" || m.role === "user") && String(m.text || "").trim().length > 0
  );
}

/** Extrae la semilla usando solo reglas locales a partir de frases reales (sin inventar nada). */
export function extractSeedLocal(room, realMsgs, parentSeed = null) {
  const topic = cleanField(room.topic || room.name || "Tema sin título", 140);
  const sentences = [];
  for (let i = 0; i < realMsgs.length; i++) {
    const m = realMsgs[i];
    const who = m.role === "user" ? "Alfredo" : (m.name || "Agente");
    const raw = String(m.text || "").replace(/\s+/g, " ").trim();
    const parts = raw.split(/(?<=[.!?])\s+/).map((p) => p.trim()).filter((p) => p.length >= 12);
    if (!parts.length && raw.length >= 6) parts.push(raw);
    for (const p of parts) {
      sentences.push({ idx: i, who, role: m.role, text: p });
    }
  }

  const pickBest = (scorer) => {
    let best = null;
    let bestScore = -1;
    for (const s of sentences) {
      const sc = scorer(s);
      if (sc > bestScore) {
        bestScore = sc;
        best = s;
      }
    }
    return bestScore > 0 ? best : null;
  };

  // 1. Idea más fuerte: prioriza notas de pizarra o frases con propuesta/conclusión real
  const board = (room.board || []).filter((n) => String(n.text || "").trim());
  const ideaRe = /\b(propongo|la clave|lo mejor|conviene|funciona|soluci[oó]n|idea|conclusi[oó]n|hay que|sirve|vale la pena|ventaja|enfoque|estrategia)\b/i;
  const bestIdeaSent = pickBest((s) => {
    let sc = 0;
    if (ideaRe.test(s.text)) sc += 5;
    if (s.text.length >= 35 && s.text.length <= 240) sc += 2;
    if (s.idx >= Math.floor(realMsgs.length / 3)) sc += 1;
    return sc;
  });
  let ideaFuerte = "";
  if (board.length) {
    const lastNote = board[board.length - 1];
    ideaFuerte = cleanField(`${lastNote.by}: "${lastNote.text}"`, 280);
  } else if (bestIdeaSent) {
    ideaFuerte = cleanField(`${bestIdeaSent.who}: ${bestIdeaSent.text}`, 280);
  } else if (sentences.length) {
    const mid = sentences[Math.floor(sentences.length / 2)];
    ideaFuerte = cleanField(`${mid.who}: ${mid.text}`, 280);
  } else {
    ideaFuerte = "No se alcanzó a concretar una idea principal en los mensajes.";
  }

  // 2. Desacuerdo abierto: busca contraste o choque real entre mensajes
  const clashRe = /\b(pero|aunque|sin embargo|no estoy de acuerdo|en contra|el problema|riesgo|cuidado|ojo|no funciona|duda|falso|al rev[eé]s|falla|dif[ií]cil|caro|no conviene|discrepo)\b/i;
  const bestClash = pickBest((s) => {
    let sc = 0;
    if (clashRe.test(s.text)) sc += 6;
    if (s.idx >= Math.floor(realMsgs.length / 2)) sc += 2;
    if (s.text.length >= 30 && s.text.length <= 250) sc += 1;
    return sc;
  });
  const desacuerdo = bestClash
    ? cleanField(`${bestClash.who} señaló: ${bestClash.text}`, 280)
    : "No quedó un choque directo en estos mensajes; coincidieron sin contrastar otra postura.";

  // 3. Pregunta clave: busca preguntas reales hechas en el chat
  const bestQ = pickBest((s) => {
    if (!s.text.includes("?")) return 0;
    let sc = 5;
    if (s.idx >= Math.floor(realMsgs.length / 2)) sc += 3;
    if (s.text.length >= 20 && s.text.length <= 220) sc += 2;
    return sc;
  });
  const preguntaClave = bestQ
    ? cleanField(`${bestQ.who}: ${bestQ.text}`, 260)
    : bestClash
      ? cleanField(`¿Cómo resolver lo que planteó ${bestClash.who} sobre "${topic}" sin perder la idea principal?`, 260)
      : cleanField(`¿Qué dato real falta comprobar para decidir sobre "${topic}"?`, 260);

  // 4. Siguiente paso concreto desde el celular
  const pending = (room.tasks || []).filter((t) => t.status !== "done");
  const stepRe = /\b(prueba|probar|busca|buscar|abre|abrir|haz|hacer|revisa|revisar|anota|anotar|manda|mandar|crea|crear|empieza|empezar|paso|cotiza|verifica|compara|escribe)\b/i;
  const bestStep = pickBest((s) => {
    let sc = 0;
    if (stepRe.test(s.text)) sc += 5;
    if (s.idx >= Math.floor(realMsgs.length / 2)) sc += 2;
    if (s.text.length >= 25 && s.text.length <= 220) sc += 1;
    return sc;
  });
  let siguientePaso = "";
  if (pending.length) {
    siguientePaso = cleanField(`Desde tu cel, atiende la tarea pendiente: ${pending[0].text}`, 260);
  } else if (bestStep) {
    siguientePaso = cleanField(`Desde tu cel: ${bestStep.text}`, 260);
  } else {
    siguientePaso = cleanField(`Desde tu cel, anota en tus notas una prueba rápida de 10 minutos para validar: "${topic}".`, 260);
  }

  // Resumen corto de dónde se quedó
  const firstMsg = realMsgs[0];
  const lastMsg = realMsgs[realMsgs.length - 1];
  const firstWho = firstMsg.role === "user" ? "Alfredo" : (firstMsg.name || "Agente");
  const lastWho = lastMsg.role === "user" ? "Alfredo" : (lastMsg.name || "Agente");
  const lastLine = cleanField(String(lastMsg.text || "").split(/(?<=[.!?])\s+/)[0] || lastMsg.text, 170);
  const resumen = cleanField(
    `En ${realMsgs.length} mensajes sobre "${topic}" (de ${firstWho} hasta ${lastWho}), la plática se quedó en: ${lastLine}`,
    300
  );

  const cambios = parentSeed
    ? computeLocalChanges(parentSeed, { resumen, ideaFuerte, desacuerdo, preguntaClave, siguientePaso })
    : "";

  return { resumen, ideaFuerte, desacuerdo, preguntaClave, siguientePaso, cambios };
}

export function computeLocalChanges(prev, curr) {
  if (!prev) return "";
  const diffs = [];
  const check = (key, label) => {
    const sim = topicSimilarity(prev[key] || "", curr[key] || "");
    if (sim < 0.72 && normText(prev[key]) !== normText(curr[key])) diffs.push(label);
  };
  check("ideaFuerte", "la idea más fuerte");
  check("desacuerdo", "el desacuerdo abierto");
  check("preguntaClave", "la pregunta clave");
  check("siguientePaso", "el siguiente paso");
  if (!diffs.length) {
    return `Se mantuvo la misma línea que en v${prev.version || 1}, sin cambios grandes en los puntos principales.`;
  }
  return cleanField(
    `Respecto a v${prev.version || 1}, cambió ${diffs.join(", ")}. Nuevo enfoque: ${cleanField(curr.ideaFuerte, 150)}`,
    320
  );
}

function parseJsonObject(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Genera y guarda una nueva Semilla (o nueva versión encadenada) a partir de la sala actual. */
export async function createSeedFromRoom(state, room, { force = false, signal = null } = {}) {
  ensureSeeds(state);
  const realMsgs = realMessagesOf(room);
  if (realMsgs.length < 2) {
    return { ok: false, reason: "Necesitas al menos 2 mensajes reales para crear una semilla." };
  }

  const lastMsgId = realMsgs[realMsgs.length - 1].id || "";
  if (!force) {
    const dup = state.seeds.find((s) => s.roomId === room.id && s.lastMsgId === lastMsgId);
    if (dup) return { ok: true, seed: dup, reused: true };
  }

  const topic = cleanField(room.topic || room.name || "Sin tema", 140);
  const parentSeed = findMatchingSeed(state, topic, room.plantedSeed || null);
  const chainId = parentSeed ? parentSeed.chainId : uid("chn");
  const version = parentSeed ? (parentSeed.version || 1) + 1 : 1;
  const parentId = parentSeed ? parentSeed.id : null;

  let fields = null;
  let method = "local";

  if (countConfiguredKeys().total > 0) {
    try {
      const transcript = realMsgs
        .slice(-36)
        .map((m) => {
          const who = m.role === "user" ? "Alfredo" : (m.name || "Agente");
          return `${who}: ${String(m.text || "").replace(/\s+/g, " ").slice(0, 420)}`;
        })
        .join("\n");

      const prevBlock = parentSeed
        ? `\nSEMILLA ANTERIOR (v${parentSeed.version}):\n- Resumen: ${parentSeed.resumen}\n- Idea más fuerte: ${parentSeed.ideaFuerte}\n- Desacuerdo abierto: ${parentSeed.desacuerdo}\n- Pregunta clave: ${parentSeed.preguntaClave}\n- Siguiente paso: ${parentSeed.siguientePaso}\n`
        : "";

      const systemPrompt = [
        "Eres un extractor ultra estricto de conversaciones en español mexicano claro y corto.",
        "Tu trabajo es convertir la conversación REAL en un objeto JSON llamado Semilla.",
        "REGLA DE ORO: Usa SOLO lo que realmente se dijo en los mensajes. PROHIBIDO inventar datos, nombres, cifras, fuentes o conclusiones que no estén en el texto.",
        "Si no hubo un desacuerdo claro, dilo honestamente en 1 frase corta basada en la plática.",
        "El campo siguientePaso debe ser una acción concreta que Alfredo pueda hacer desde su celular.",
        parentSeed
          ? "Además compara contra la SEMILLA ANTERIOR y escribe en 'cambios' qué cambió exactamente entre v" + parentSeed.version + " y esta nueva ronda, usando solo lo que se dijo."
          : "Como es versión 1, deja 'cambios' como cadena vacía "".",
        "Devuelve ÚNICAMENTE un JSON válido sin texto extra con estas llaves exactas:",
        '{"resumen":"...","ideaFuerte":"...","desacuerdo":"...","preguntaClave":"...","siguientePaso":"...","cambios":"..."}',
        "Cada valor debe ser corto (1 a 2 frases, máximo 260 caracteres), directo y fácil de leer en pantalla de celular."
      ].join("\n");

      const userPrompt = `Tema de la sala: "${topic}".${prevBlock}\nCONVERSACIÓN REAL:\n${transcript}\n\nDevuelve solo el JSON de la Semilla:`;

      const res = await generateCompletion({
        systemPrompt,
        userPrompt,
        maxTokens: 520,
        temperature: 0.2,
        signal
      });
      const parsed = parseJsonObject(res.text);
      if (
        parsed &&
        typeof parsed.ideaFuerte === "string" && parsed.ideaFuerte.trim() &&
        typeof parsed.desacuerdo === "string" && parsed.desacuerdo.trim() &&
        typeof parsed.preguntaClave === "string" && parsed.preguntaClave.trim() &&
        typeof parsed.siguientePaso === "string" && parsed.siguientePaso.trim()
      ) {
        fields = {
          resumen: cleanField(parsed.resumen || parsed.ideaFuerte, 300),
          ideaFuerte: cleanField(parsed.ideaFuerte, 280),
          desacuerdo: cleanField(parsed.desacuerdo, 280),
          preguntaClave: cleanField(parsed.preguntaClave, 260),
          siguientePaso: cleanField(parsed.siguientePaso, 260),
          cambios: parentSeed
            ? cleanField(parsed.cambios || computeLocalChanges(parentSeed, parsed), 320)
            : ""
        };
        method = "llm";
      }
    } catch {
      // Cae a extracción local sin romper nada
    }
  }

  if (!fields) {
    fields = extractSeedLocal(room, realMsgs, parentSeed);
    method = "local";
  }

  const seed = {
    id: uid("sem"),
    chainId,
    version,
    parentId,
    createdAt: Date.now(),
    roomId: room.id,
    roomName: room.name || "Sala",
    roomEmoji: room.emoji || "💬",
    topic,
    sourceMessageCount: realMsgs.length,
    lastMsgId,
    method,
    ...fields
  };

  state.seeds.push(seed);
  // Tope razonable para no llenar localStorage (mantiene las últimas 120 versiones)
  if (state.seeds.length > 120) {
    state.seeds = state.seeds.slice(-120);
  }
  return { ok: true, seed, reused: false };
}

/** Convierte una semilla en el objeto compacto que se guarda en room.plantedSeed. */
export function makePlantedPayload(seed) {
  return {
    seedId: seed.id,
    chainId: seed.chainId,
    version: seed.version || 1,
    topic: seed.topic || "",
    resumen: seed.resumen || "",
    ideaFuerte: seed.ideaFuerte || "",
    desacuerdo: seed.desacuerdo || "",
    preguntaClave: seed.preguntaClave || "",
    siguientePaso: seed.siguientePaso || ""
  };
}

/** Bloque de contexto que se inyecta en los prompts cuando una sala tiene una semilla plantada. */
export function buildPlantedPromptBlock(planted) {
  if (!planted || !planted.seedId) return "";
  return [
    `🌱 SEMILLA PLANTADA (v${planted.version || 1} — continuación de sesión anterior, NO empieces de cero):`,
    planted.resumen ? `- Dónde se quedó: ${planted.resumen}` : "",
    planted.ideaFuerte ? `- Idea más fuerte que ya salió: ${planted.ideaFuerte}` : "",
    planted.desacuerdo ? `- Desacuerdo abierto (ARRANCA DIRECTO DESDE AQUÍ): ${planted.desacuerdo}` : "",
    planted.preguntaClave ? `- Pregunta clave por resolver: ${planted.preguntaClave}` : "",
    planted.siguientePaso ? `- Siguiente paso previo: ${planted.siguientePaso}` : "",
    "REGLA DE CONTINUIDAD: Prohibido repetir o resumir lo ya acordado. Entren directo a destrabar el desacuerdo abierto y responder la pregunta clave con avances nuevos."
  ].filter(Boolean).join("\n");
}

/** Compara dos versiones de una semilla campo por campo. */
export function compareSeeds(seedA, seedB) {
  const fields = [
    { key: "resumen", label: "📍 Dónde se quedó" },
    { key: "ideaFuerte", label: "💡 Idea más fuerte" },
    { key: "desacuerdo", label: "⚡ Desacuerdo abierto" },
    { key: "preguntaClave", label: "❓ Pregunta clave" },
    { key: "siguientePaso", label: "📱 Siguiente paso" }
  ];
  return fields.map((f) => {
    const a = String(seedA?.[f.key] || "");
    const b = String(seedB?.[f.key] || "");
    const same = normText(a) === normText(b) || topicSimilarity(a, b) >= 0.85;
    return { ...f, a, b, changed: !same };
  });
}

/** Formatea una semilla como texto limpio para copiar o compartir desde el celular. */
export function seedToText(seed) {
  const lines = [
    `🌱 La Semilla (v${seed.version || 1}) — ${seed.topic || "Sala IA"}`,
    `📍 Dónde se quedó: ${seed.resumen || "—"}`,
    `💡 Idea más fuerte: ${seed.ideaFuerte || "—"}`,
    `⚡ Desacuerdo abierto: ${seed.desacuerdo || "—"}`,
    `❓ Pregunta clave: ${seed.preguntaClave || "—"}`,
    `📱 Siguiente paso: ${seed.siguientePaso || "—"}`
  ];
  if (seed.cambios) lines.push(`🔄 Qué cambió vs v${Math.max(1, (seed.version || 2) - 1)}: ${seed.cambios}`);
  return lines.join("\n");
}
