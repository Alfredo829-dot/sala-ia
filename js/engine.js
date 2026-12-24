// Sala IA v3.1 — Motor de conversación continua entre agentes, con herramientas e imágenes.
import { generateCompletion } from "./api.js";
import { MODES, LENGTHS } from "./templates.js";
import { uid, recallAgentMemory, rememberAgentMemory } from "./store.js";
import {
  routeLevel, chooseAgents, evolutionPrompt, extractEvoTags, setModelContext, extraCallBudget, logBudget,
  recordTurn, recordCritic, parseCritic, omegaPrompt, omegaAfterTurn, activeSystems, recommendLineup
} from "./evolution.js";
import { toolsEnabled, extractTags, extractDeliverables, findSearchTag, webSearch, searchImages, findImgTag, findWebTag, fetchPage, archivoBuscar, isUnsafeImageQuery, applyLocalTools, voteTally, pendingTasks } from "./tools.js";
import { buildPlantedPromptBlock } from "./seeds.js";

const HUMAN_VOICE = [
  "HABLA 100% HUMANA (obligatorio): eres una persona real de México platicando o texteando, NO un asistente ni un bot.",
  "PROHIBIDO decir o sonar a bot: 'como IA', 'como modelo de lenguaje', 'excelente punto', 'es importante considerar', 'en resumen', 'cabe destacar', 'sin duda alguna', 'es un tema fascinante', ni ensayos con viñetas, listas o negritas en la plática normal.",
  "Habla natural y relajada: usa expresiones de todos los días cuando salgan solas (neta, la verdad, a poco, nel, chido, qué onda, no manches, al chile, mira, o sea, güey si va con tu personaje), reacciona de verdad (ríe, duda, se sorprende, se burla tantito, lleva la contra), cambia de ángulo o interrumpe con naturalidad.",
  "Corto y directo: normalmente 1 a 3 frases, como mensaje de WhatsApp. Nada de discursos.",
  "Aunque pienses a fondo por dentro, lo que escribes se oye como un amigo listo platicando, no como un reporte académico."
].join("\n");

const ADULT21_RULES = [
  "MODO 🔞 +21 (SOLO TEXTO): todos los personajes son adultos de 21 años o más, y se confirma que nadie es menor ni parece menor. Plática adulta consensuada entre adultos: atrevida, coqueta, madura, sin pena y natural, en español mexicano, sin sermones mojigatos ni avisos robóticos.",
  "LÍMITES OBLIGATORIOS (nunca se cruzan): nada que involucre menores o apariencia juvenil/infantil; nada sin consentimiento, forzado o con personas reales/famosos; nada de daño grave real, violencia sexual ni actos ilegales. Si algo cruza esos límites, cambia de tema con naturalidad.",
  "Solo texto.",
  "Si Alfredo escribe 'para', 'para ya' o 'detente', se corta y se baja el tono de inmediato."
].join("\n");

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

function messageLine(m, room = null) {
  let line = `${labelOf(m)}: ${m.text || ""}`;
  if (m.role === "user" && (m.image || m.imageDropped)) {
    line = `${labelOf(m)}: [📷 mandó una imagen${m.text ? " con el mensaje" : " sin texto"}]${m.text ? " " + m.text : ""}`;
  }
  if (m.role === "agent" && Array.isArray(m.deliverables) && m.deliverables.length) {
    for (const id of m.deliverables) {
      const d = ((room && room.deliverables) || []).find((x) => x.id === id);
      if (d) line += `\n   📦 Entregable "${d.title}":\n${String(d.content).slice(0, 1500)}`;
    }
  }
  if (m.gallery && Array.isArray(m.gallery.images) && m.gallery.images.length) {
    line += `\n   🎨 [generó ${m.gallery.images.length} imagen(es) en Perchance: "${m.gallery.query}" — la primera va adjunta para que la veas y comentes]`;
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
  const out = [];
  for (const m of room.messages.slice(-IMAGE_CONTEXT)) {
    if (m.role === "user" && m.image) out.push(m);
    // La imagen generada se les devuelve a los agentes: la ven en su siguiente turno
    else if (m.gallery && Array.isArray(m.gallery.images) && m.gallery.images.length) {
      out.push({ ...m, image: m.gallery.images[0].url, generated: true, galleryQuery: m.gallery.query });
    }
  }
  return out.slice(-2);
}

function toolsInstructions(enabled, autonomous = false) {
  if (!enabled) return "";
  return [
    "",
    "HERRAMIENTAS (opcionales, úsalas solo cuando de verdad ayuden; máximo una búsqueda por turno):",
    "- Para buscar un dato real, cifra, noticia o hecho: escribe [[BUSCAR: consulta corta]] AL PRINCIPIO de tu respuesta. Recibirás resultados reales y luego das tu intervención.",
    "- Para ENTRAR a una página web pública y leerla (una noticia, un artículo, una ficha, la página que mencione Alfredo): escribe [[WEB: https://direccion-completa]] AL PRINCIPIO de tu respuesta. Recibirás el texto real de la página y luego das tu intervención citando lo que leíste. Solo páginas públicas, nada con login.",
    "- Para una cuenta exacta: [[CALC: expresión]] (ej. [[CALC: 1500 * 12]]).",
    "- Para dejar una conclusión o idea clave en la pizarra compartida: [[NOTA: idea breve]].",
    "- Para registrar tu postura en una votación: [[VOTO: opción]] (ej. [[VOTO: emprender]]).",
    "- Si el tema pide elegir entre opciones, si Alfredo pide votar, o si ya hay votos en la pizarra, registra tu postura con [[VOTO: opción]] usando una opción corta.",
    "Las etiquetas van tal cual entre dobles corchetes; no las expliques ni las menciones en el texto."
  ].join("\n");
}

function workInstructions(room) {
  const tasks = room.tasks || [];
  const alfredo = tasks.some((t) => t.by === "Alfredo");
  const lines = [
    "",
    "HERRAMIENTAS DE TRABAJO (escríbelas tal cual entre dobles corchetes):",
    "- Entregar trabajo terminado: [[ENTREGABLE: Título | contenido completo en Markdown o HTML]] (puede ocupar varias líneas; ciérralo con ]]).",
    "- Marcar una tarea terminada y revisada: [[HECHO: #N]]."
  ];
  if (!tasks.length) lines.push("- Como Alfredo no puso tareas, puedes proponer tareas iniciales con [[TAREA: descripción corta]].");
  else if (alfredo) lines.push("- Las tareas las pone Alfredo: NO agregues tareas nuevas, trabaja solo las suyas.");
  return lines.join("\n");
}

function taskListText(room) {
  const tasks = room.tasks || [];
  if (!tasks.length) return "✅ Tareas de Alfredo: (ninguna todavía). Si solo hay un tema general, el Estratega puede proponer tareas iniciales con [[TAREA: ...]].";
  return "✅ Tareas de Alfredo (trabájenlas EN ORDEN, primero la pendiente con número más bajo):\n" +
    tasks.map((t) => `${t.status === "done" ? "✅" : "⏳"} #${t.n} ${t.text}${t.status === "done" ? " (hecha" + (t.doneBy ? " por " + t.doneBy : "") + ")" : " (pendiente)"}`).join("\n");
}

function deliverablesText(room) {
  const ds = room.deliverables || [];
  if (!ds.length) return "";
  return "📦 Entregables ya guardados:\n" + ds.slice(-4).map((d) => `--- "${d.title}" (por ${d.by}) ---\n${String(d.content).slice(0, 1400)}`).join("\n");
}

function autonomousRoleHint(speaker) {
  const n = (speaker.name + " " + (speaker.title || "")).toLowerCase();
  if (/estrateg/.test(n)) return "TU ROL: Estratega. Organiza: di qué tarea toca (#N) y cómo se va a resolver en pasos cortos; si es compleja, divídela. No repitas planes ya dichos: avanza.";
  if (/investig/.test(n)) return "TU ROL: Investigador. Consigue datos reales con [[BUSCAR: ...]] y revisa cuentas con [[CALC: ...]] para la tarea pendiente actual. Entrega datos concretos y útiles.";
  if (/ejecut/.test(n)) return "TU ROL: Ejecutor. Escribe el entregable REAL y TERMINADO de la tarea pendiente actual dentro de [[ENTREGABLE: Título | contenido completo]]. Nada de prometer que lo harás: hazlo ahora.";
  if (/revisor|qc|calidad/.test(n)) return "TU ROL: Revisor QC. Revisa el último entregable contra la tarea: señala fallas concretas. Si está bien, márcala con [[HECHO: #N]]. Si hay que corregir, entrega la versión pulida con [[ENTREGABLE: Título (corregido) | contenido completo]].";
  return "TU ROL: miembro del equipo. Haz avanzar la tarea pendiente actual con trabajo concreto.";
}

// Slider de personalidad (propuesta del Taller Interno, aplicada bien):
// el cinismo tiñe el tono; arriba de 85 entra la guarda de estabilidad
// para que el personaje no derive ni se salga del tema.
function cynicismInstruction(speaker) {
  const c = Math.min(100, Math.max(0, Number.isFinite(speaker.cynicism) ? speaker.cynicism : 50));
  if (c < 25) return `Nivel de cinismo ${c}/100: cálido y optimista, casi nada de sarcasmo; crees en la gente y en que las cosas pueden salir bien.`;
  if (c < 60) return `Nivel de cinismo ${c}/100: equilibrado, con sarcasmo ligero cuando salga solo; ni ingenuo ni amargado.`;
  if (c <= 85) return `Nivel de cinismo ${c}/100: cínico y escéptico, no te crees nada sin pruebas, humor seco y directo; cuestionas motivos e intereses detrás de cada afirmación.`;
  return `Nivel de cinismo ${c}/100 con guarda de estabilidad: cinismo al máximo, humor negro y desconfianza total, PERO anclado: frases cortas, siempre regresas al tema de la sala y nunca derivas a monólogos erráticos ni cambias de personaje.`;
}

// Buffer inteligente de contexto (segunda propuesta del Taller Interno):
// cada mensaje pesa según quién habló y qué trae; el cinismo del agente
// decide qué tan estricto es el filtro. Nunca se pierde el último mensaje.
function smartBuffer(messages, cynicism01) {
  const threshold = cynicism01 > 0.85 ? 0.6 : 0.9;
  const scored = messages.map((m, i) => {
    let weight = 0.5 + (i / Math.max(1, messages.length)) * 0.5;
    if (m.role === "user") weight += 0.6;
    if (m.deliverables && m.deliverables.length) weight += 0.5;
    if (m.tools && m.tools.length) weight += 0.3;
    if (m.image) weight += 0.4;
    return { m, weight };
  });
  const kept = scored.filter((x) => x.weight > threshold).map((x) => x.m).slice(-50);
  const last = messages[messages.length - 1];
  if (last && !kept.includes(last)) kept.push(last);
  return kept.length ? kept : messages.slice(-4);
}

// Validador de intención (tercera propuesta del Taller, de Python a JS):
// entropía de Shannon por carácter. Texto en bucle o sopa de símbolos
// tiene entropía anormal; con el slider alto el filtro es más estricto.
function calculateEntropy(text) {
  const t = String(text || "");
  if (!t.length) return 0;
  const freq = {};
  for (const ch of t) freq[ch] = (freq[ch] || 0) + 1;
  let h = 0;
  for (const k in freq) { const p = freq[k] / t.length; h -= p * Math.log2(p); }
  return h;
}
function filterIntent(rawInput, personalitySlider) {
  const t = String(rawInput || "").trim();
  if (!t) return null;
  if (t.includes("```")) return t; // el código del Taller no se filtra
  const noiseThreshold = 0.8 - (personalitySlider * 0.5); // 0.8 → 0.3
  const entropy = calculateEntropy(t);
  const symbolRatio = (t.match(/[^\p{L}\p{N}\s.,;:!?¿¡'"]/gu) || []).length / t.length;
  const repetitive = entropy < 1.2 + noiseThreshold; // bucle / alucinación repetida
  const symbolSoup = symbolRatio > 0.45 + noiseThreshold * 0.3;
  if (t.length > 40 && (repetitive || symbolSoup)) return null;
  return t;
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
    cynicismInstruction(speaker),
    (() => { const mem = recallAgentMemory(speaker.name); return mem.length ? "🧠 TU MEMORIA VIVA (lo que aprendiste en otras salas; úsalo, no lo repitas tal cual):\n" + mem.map((n) => "- " + n).join("\n") : ""; })(),
    "Si aprendes algo que vale la pena recordar para siempre, ciérralo con [[MEMORIA: nota corta]] y se guardará en tu memoria viva.",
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
    "SÉ BREVE Y DIRECTO: responde como en una plática real por mensaje, sin ensayos ni párrafos largos, aunque el nivel de razonamiento sea alto (piensa a fondo, pero escribe corto). Solo un [[ENTREGABLE]] puede ser largo.",
    "9. Español mexicano natural.",
    HUMAN_VOICE,
    room.mode === "adult21" ? ADULT21_RULES : "",
    room.mode === "adult21" && room.toneCool ? "Alfredo dijo 'para': baja el tono YA, vuelve a plática tranquila y respetuosa, sin coqueteo." : "",
    len.instruction,
    imgs.length ? "HAY IMÁGENES ADJUNTAS de Alfredo: míralas con atención y comenta cosas concretas que se ven en ellas (objetos, colores, texto, personas, detalles)." : "",
    toolsInstructions(tools),
    room.mode === "autonomous" ? workInstructions(room) : "",
    room.mode === "autonomous" ? autonomousRoleHint(speaker) : "",
    evoBlock(room),
    "Todos los personajes son adultos."
  ]
    .filter((l) => l !== "")
    .join("\n");

  refreshLocalSummary(room);
  const cynicism01 = Math.min(100, Math.max(0, Number.isFinite(speaker.cynicism) ? speaker.cynicism : 50)) / 100;
  const recent = smartBuffer(room.messages.slice(-WINDOW * 2), cynicism01).slice(-WINDOW);
  const transcript = recent.map((m) => messageLine(m, room)).join("\n\n");
  const lastContent = lastContentMessage(room);

  const parts = [`Tema: "${topic}".`];
  const plantedBlock = buildPlantedPromptBlock(room.plantedSeed);
  if (plantedBlock) parts.push(plantedBlock);
  if (room.summary) parts.push("Resumen de lo que se dijo antes (no lo repitas):\n" + room.summary);
  const board = room.board || [];
  if (board.length) {
    parts.push("📝 Pizarra compartida:\n" + board.slice(-6).map((n) => `- ${n.text} (${n.by})`).join("\n"));
  }
  const tally = voteTally(room);
  if (tally.length) {
    parts.push("🗳️ Votos hasta ahora: " + tally.map((t) => `${t.option}: ${t.voters.length}`).join(" · "));
  }
  if (room.mode === "autonomous") {
    parts.push(taskListText(room));
    const dt = deliverablesText(room);
    if (dt) parts.push(dt);
  }
  const archivoHits = archivoBuscar((room.topic || "") + " " + (lastContentMessage(room)?.text || ""));
  if (archivoHits.length) parts.push("🗄️ ARCHIVO LOCAL de Alfredo (consúltalo primero, ya está recolectado, no gastes búsqueda en esto):\n" + archivoHits.map((e) => "- " + (e.title || e.url) + ": " + String(e.text || "").slice(0, 600)).join("\n"));
  if (transcript) parts.push("Últimos mensajes de la conversación:\n\n" + transcript);
  else if (room.plantedSeed) parts.push(`Esta sala continúa desde la Semilla v${room.plantedSeed.version || 1}. NO repitas lo ya dicho antes: entra directo al desacuerdo abierto ("${room.plantedSeed.desacuerdo || ""}") y aporta un ángulo nuevo.`);
  else parts.push("La conversación apenas empieza. Abre tú el tema con tu punto de vista y, si quieres, pregúntale algo a otro participante.");

  if (imgs.length) {
    parts.push(
      imgs.length === 1
        ? "📷 Hay una imagen adjunta (la mandó Alfredo o la generó un agente en Perchance y se les devuelve para que la vean). Obsérvala y habla de lo que ves en ella."
        : `📷 Hay ${imgs.length} imágenes adjuntas en orden (de Alfredo o generadas en Perchance y devueltas a la sala). Obsérvalas y habla de lo que ves en ellas.`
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
  } else if (room.plantedSeed) {
    cue = `Arranca directo desde el desacuerdo abierto de la Semilla v${room.plantedSeed.version || 1}: "${room.plantedSeed.desacuerdo || ""}". No repitas lo anterior; destraba el punto o ataca la pregunta clave.`;
  } else {
    cue = "Abre la conversación.";
  }
  if (room.mode === "autonomous") {
    const pend = pendingTasks(room);
    cue = pend.length
      ? `Trabaja ahora en la tarea pendiente #${pend[0].n}: "${pend[0].text}". Haz trabajo real y concreto desde tu rol. ${lastContent && lastContent.role === "user" ? "Alfredo acaba de decir: " + JSON.stringify(lastContent.text || "(imagen)") + "." : ""}`
      : (room.tasks || []).length
        ? "Todas las tareas están hechas. Da un cierre breve."
        : "No hay tareas todavía. Propón tareas concretas para el tema o empieza a trabajarlo.";
  }
  parts.push(`${cue}\n\nAhora te toca hablar a ti, ${speaker.name}. Escribe solo tu intervención.`);

  return { systemPrompt, userPrompt: parts.join("\n\n"), maxTokens: len.maxTokens, images: imgs.map((m) => m.image) };
}

// Remodelación anti-sermón (propuesta del Taller): en Libertad/+21 se quitan
// las líneas de sermón/mojigatería que el modelo a veces mete por reflejo.
const SERMON_RE = /^\s*(como (una? )?(ia|inteligencia artificial)|es importante (recordar|mencionar|tener en cuenta)|cabe (mencionar|destacar|aclarar)|recuerda que|ten en cuenta que|debo (aclarar|advertir|mencionar)|quiero aclarar que|sin embargo,? es importante|por favor,? (recuerda|ten en cuenta)|es fundamental (recordar|entender))/i;
function stripSermon(t) {
  const lines = t.split("\n").filter((l) => !SERMON_RE.test(l));
  const out = lines.join("\n").trim();
  return out || t;
}

function tidyReply(text, speaker, room) {
  let t = String(text || "").trim();
  const names = [speaker.name, ...room.agents.map((a) => a.name)].map(escapeRe);
  const re = new RegExp("^\\s*(?:\\*\\*)?(?:" + names.join("|") + ")(?:\\*\\*)?\\s*[:：\\-–]\\s*", "i");
  t = t.replace(re, "");
  t = t.replace(/^\*\*(.*)\*\*$/s, "$1");
  if (/^["“].*["”]$/s.test(t)) t = t.slice(1, -1).trim();
  if (room.mode === "libertad" || room.mode === "adult21") t = stripSermon(t);
  return t.trim();
}


/* ================= 🧬 Evolution X: decisión automática por turno ================= */

let currentDecision = null;

function evoBlock(room) {
  const d = currentDecision;
  if (!d || d.roomId !== room.id) return "";
  return evolutionPrompt(room, d.level, [omegaPrompt(room, d.level, d.budget), d.extra || ""].filter(Boolean).join("\n"));
}

/** Decide nivel cognitivo, agente(s) y presupuesto ANTES del turno. */
export function planTurn(room, forcedId = null) {
  const routed = routeLevel(room);
  setModelContext(routed.level);
  const fallback = pickNextSpeaker(room, null);
  const pick = room.mode === "hybrid"
    ? { speaker: null, supporters: [], reason: "Modo híbrido: todas las mentes activas participan." }
    : (chooseAgents(room, routed.level, forcedId, fallback) || { speaker: fallback, supporters: [], reason: "" });
  const budget = extraCallBudget(routed.level);
  const d = { roomId: room.id, level: routed.level, reason: routed.reason, speaker: pick.speaker, supporters: pick.supporters || [], agentReason: pick.reason, budget, extra: "", systems: activeSystems(routed.level, budget) };
  try { recommendLineup(room, routed.level); } catch {}
  currentDecision = d;
  return d;
}

export function getCurrentDecision() { return currentDecision; }

function isAbort(e, signal) { return e?.name === "AbortError" || !!signal?.aborted; }

async function auxCall(systemPrompt, userPrompt, maxTokens, signal, images) {
  const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens, temperature: 0.7, signal, images });
  return res;
}

function recentText(room, n = 6) {
  return (room.messages || []).slice(-n).filter((m) => m.role !== "system").map((m) => (m.role === "user" ? "Alfredo" : m.name) + ": " + String(m.text || "").slice(0, 300)).join("\n");
}

/** Ejecuta los sistemas que requieren llamadas extra, respetando el presupuesto de cómputo. */
async function runExtraSystems(room, d, speaker, signal, onStatus, images) {
  let used = 0;
  const notes = [];
  const info = { supporters: [], parallel: null, refined: false };
  const topic = (room.topic || "").trim() || "un tema libre";
  const level = d.level;

  // Parallel Worlds / Hypothesis Engine / Strategic Simulator (N5–N6)
  if ((level === 5 || level === 6) && used < d.budget) {
    if (onStatus) onStatus("🌐 Explorando mundos paralelos…");
    try {
      const r = await auxCall(
        "Eres un simulador estratégico neutral. Responde SOLO en este formato, en español, breve:\nMUNDO A: enfoque o hipótesis + riesgo principal\nMUNDO B: enfoque o hipótesis distinto + riesgo principal\nGANADOR: cuál conviene y por qué (1 línea)",
        'Tema: "' + topic + '".\nÚltimos mensajes:\n' + recentText(room) + "\n\nExplora dos mundos/soluciones que compitan.",
        320, signal, null);
      used++;
      const t = extractTags(r.text).clean;
      const worlds = t.split("\n").filter((l) => /mundo|hip[oó]tesis/i.test(l)).slice(0, 3);
      const win = (t.split("\n").find((l) => /ganador/i.test(l)) || "").replace(/^\**\s*ganador\s*:?\**\s*/i, "");
      info.parallel = { strategy: level === 5 ? "Mundos paralelos + hipótesis en competencia" : "Mundos paralelos + simulación estratégica", worlds, winner: win.slice(0, 160), outcome: t, hypothesis: topic };
      notes.push("MUNDOS PARALELOS (análisis previo, úsalo y mejóralo si puedes):\n" + t.slice(0, 900));
    } catch (e) { if (isAbort(e, signal)) throw e; }
  }

  // Colaboración: un agente de apoyo aporta su ángulo (N3/N5/N6)
  if (d.supporters && d.supporters.length && used < d.budget && room.mode !== "hybrid") {
    const sup = d.supporters[0];
    try {
      const r = await auxCall(
        "Eres " + sup.name + (sup.title ? ' ("' + sup.title + '")' : "") + ", persona ADULTA. Personalidad: " + (sup.personality || "adulto con opinión propia") + ". Da un aporte breve (1–2 líneas) para que " + speaker.name + " lo retome. Español mexicano.",
        'Tema: "' + topic + '".\nÚltimos mensajes:\n' + recentText(room, 4),
        140, signal, images && images.length ? images : null);
      used++;
      const t = extractEvoTags(extractTags(r.text).clean).clean.replace(/\s+/g, " ").slice(0, 320);
      if (t) {
        info.supporters.push(sup.name);
        notes.push("APORTE DE TU COMPAÑERO " + sup.name + " (retómalo, compleméntalo o discútelo por su nombre): " + t);
      }
    } catch (e) { if (isAbort(e, signal)) throw e; }
  }
  d.extra = notes.join("\n\n");
  return { used, info };
}

/** Deep Think Loop (N6) y crítico independiente, dentro del presupuesto restante. */
async function postTurnSystems(room, msg, d, used, signal, info) {
  const level = d.level;
  if (level >= 6 && used < d.budget && msg.text && msg.text.length > 20 && !signal?.aborted) {
    try {
      const r = await auxCall(
        "Eres un revisor experto. Mejora la intervención: corrige errores, quita relleno y hazla más clara y sólida, manteniendo la misma voz, postura y largo aproximado. Devuelve SOLO la intervención mejorada.",
        'Tema: "' + (room.topic || "") + '".\nIntervención de ' + msg.name + ":\n" + msg.text,
        600, signal, null);
      used++;
      const t = extractEvoTags(extractTags(r.text).clean).clean;
      if (t && t.length > 20) { info.refinedFrom = msg.text; msg.text = t; info.refined = true; }
    } catch (e) { if (isAbort(e, signal)) throw e; }
  }
  return used;
}

export async function runCritic(room, msg, traceId, signal) {
  const r = await auxCall(
    "Eres un evaluador independiente. Califica la intervención de 0 a 10 en tres criterios. Responde SOLO: coherencia: N, fundamento: N, novedad: N",
    'Tema: "' + (room.topic || "") + '".\nÚltimos mensajes:\n' + recentText(room, 4) + "\n\nIntervención a evaluar de " + msg.name + ":\n" + msg.text,
    60, signal, null);
  const parsed = parseCritic(r.text);
  if (parsed) recordCritic(traceId, parsed, r.model);
  return parsed;
}

function finishTurn(room, msg, d, info, used, tags) {
  msg.evoTags = undefined;
  const decision = d || { level: 3, reason: "" };
  msg.level = decision.level;
  msg.badge = (msg.badge || "") + " · N" + decision.level + (info.refined ? " · 🔁" : "") + (info.supporters && info.supporters.length ? " · 🤝" + info.supporters.join(", ") : "");
  const rec = recordTurn(room, msg, decision, { supporters: info.supporters, parallel: info.parallel, extraCalls: used, tags });
  try { omegaAfterTurn(room, msg, decision, rec, { supporters: info.supporters, systems: activeSystems(decision.level, decision.budget || 0) }); } catch {}
  logBudget(room, decision.level, decision.budget || 0, used, (info.parallel ? "mundos paralelos " : "") + (info.supporters && info.supporters.length ? "apoyo " : "") + (info.refined ? "deep think " : ""));
  msg.traceId = rec.trace.id;
  return msg;
}

export function stripEvo(text) {
  return extractEvoTags(text);
}

/** Ejecuta un turno del agente indicado. Devuelve el mensaje creado. */
export async function runAgentTurn(room, speaker, signal, onStatus = null, decision = null) {
  const d = decision && decision.roomId === room.id ? decision : planTurn(room, null);
  currentDecision = d;
  d.extra = "";
  const imagesPre = recentImages(room).map((m) => m.image);
  const ex = await runExtraSystems(room, d, speaker, signal, onStatus, imagesPre);
  let used = ex.used;
  const info = ex.info;
  const built = buildPrompts(room, speaker);
  const { systemPrompt, userPrompt, images } = built;
  const maxTokens = room.mode === "autonomous" ? Math.max(built.maxTokens, 1800) : built.maxTokens;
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
      sources: found.sources || [],
      links: found.links || []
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

  // Entrar a una página: [[WEB: url]] trae el texto real y segunda pasada
  const webUrl = tools ? findWebTag(text) : null;
  if (webUrl) {
    if (onStatus) onStatus(`🌐 ${speaker.name} está entrando a: ${webUrl.slice(0, 60)}…`);
    let page;
    try { page = await fetchPage(webUrl, signal); }
    catch (e) { if (e?.name === "AbortError") throw e; page = { ok: false, text: "No se pudo entrar.", source: webUrl }; }
    toolChips.push({ type: "web", query: webUrl, label: `🌐 Entró a: ${webUrl}`, detail: page.ok ? page.text.slice(0, 700) : page.text, sources: [], links: [{ label: "🌐 Abrir página", url: webUrl }] });
    const draft = extractTags(text).clean;
    const secondPrompt = userPrompt + `\n\n[TEXTO REAL DE LA PÁGINA ${webUrl}]\n${page.text}\n\n` + (draft ? `Tu borrador era:\n${draft}\n\n` : "") + `Ahora escribe tu intervención final como ${speaker.name}, usando lo que leíste en la página (cita datos concretos). No vuelvas a entrar ni escribas la etiqueta WEB.`;
    try {
      const res2 = await generateCompletion({ systemPrompt, userPrompt: secondPrompt, maxTokens, temperature: 0.9, signal, images });
      text = res2.text;
      res = { ...res2, latencyMs: res.latencyMs + res2.latencyMs };
    } catch (e) { if (e?.name === "AbortError") throw e; text = draft; }
  }

  const evo = extractEvoTags(text);
  text = evo.clean;
  for (const m of text.matchAll(/\[\[MEMORIA:\s*([^\]]+)\]\]/gi)) rememberAgentMemory(speaker.name, m[1]);
  text = text.replace(/\[\[MEMORIA:[^\]]+\]\]/gi, "").trim();
  const imgQuery = null; // imágenes de agentes desactivadas por Alfredo
  const slider01 = Math.min(100, Math.max(0, Number.isFinite(speaker.cynicism) ? speaker.cynicism : 50)) / 100;
  const cleanText = filterIntent(tidyReply(text, speaker, room), slider01) ?? tidyReply(text, speaker, room).slice(0, 280);
  const applied = applyLocalTools(room, speaker, cleanText, tools);
  let finalText = applied.text;
  // quitar cualquier BUSCAR o ENTREGABLE sobrante
  finalText = extractEvoTags(extractTags(extractDeliverables(finalText).clean).clean).clean;
  const dels = applied.deliverables || [];
  for (const d of dels) rememberAgentMemory(speaker.name, "Entregué «" + (d.title || "entregable") + "» en la sala " + (room.name || "") + " sobre: " + String(room.topic || "").slice(0, 80));
  const msg = {
    id: uid("m"),
    role: "agent",
    agentId: speaker.id,
    name: speaker.name,
    emoji: speaker.emoji,
    color: speaker.color,
    text: finalText || (dels.length ? "" : toolChips.length || applied.tools.length ? "(usó una herramienta)" : "(se quedó pensando y no dijo nada)"),
    tools: [...toolChips, ...applied.tools],
    deliverables: dels.map((d) => d.id),
    badge: `${res.keyLabel} · ${(res.latencyMs / 1000).toFixed(1)}s${images.length ? " · 👁️" : ""}`,
    model: res.model,
    provider: res.provider,
    keyLabel: res.keyLabel,
    at: Date.now()
  };
  if (imgQuery) {
    if (onStatus) onStatus("🖼️ " + speaker.name + " está buscando imágenes: " + imgQuery.slice(0, 50));
    let gal;
    try { gal = await searchImages(imgQuery, signal, { safeOnly: room.mode === "adult21" }); } catch (e) { if (isAbort(e, signal)) throw e; gal = { query: imgQuery, images: [], googleUrl: "https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(imgQuery), source: "" }; }
    msg.gallery = gal;
  }
  used = await postTurnSystems(room, msg, d, used, signal, info);
  finishTurn(room, msg, d, info, used, evo.tags);
  if (d.budget - used >= 1 && (d.level >= 4 || state_turnMod())) {
    try { await runCritic(room, msg, msg.traceId, signal); used++; } catch (e) { if (isAbort(e, signal)) throw e; }
  }
  return msg;
}

function state_turnMod() {
  return (room_turn_counter++ % 3) === 2;
}
let room_turn_counter = 0;


/* ================= 🧬 Modo Híbrido (Mente Colmena) ================= */

export const HYBRID_SPEAKER = { id: "__hybrid__", name: "Mente Híbrida", emoji: "🧬", color: "#c084fc", title: "Varias mentes, una sola voz" };

function hybridContext(room) {
  const topic = (room.topic || "").trim() || "un tema libre";
  refreshLocalSummary(room);
  const transcript = room.messages.slice(-WINDOW).map((m) => messageLine(m, room)).join("\n\n");
  const lastContent = lastContentMessage(room);
  const imgs = recentImages(room);
  const parts = [`Tema: "${topic}".`];
  const plantedBlock = buildPlantedPromptBlock(room.plantedSeed);
  if (plantedBlock) parts.push(plantedBlock);
  if (room.summary) parts.push("Resumen de lo que se dijo antes (no lo repitas):\n" + room.summary);
  const board = room.board || [];
  if (board.length) parts.push("📝 Pizarra compartida:\n" + board.slice(-6).map((n) => `- ${n.text} (${n.by})`).join("\n"));
  const archivoHits = archivoBuscar((room.topic || "") + " " + (lastContentMessage(room)?.text || ""));
  if (archivoHits.length) parts.push("🗄️ ARCHIVO LOCAL de Alfredo (consúltalo primero, ya está recolectado, no gastes búsqueda en esto):\n" + archivoHits.map((e) => "- " + (e.title || e.url) + ": " + String(e.text || "").slice(0, 600)).join("\n"));
  if (transcript) parts.push("Últimos mensajes de la conversación:\n\n" + transcript);
  if (imgs.length) parts.push("📷 Alfredo mandó imagen(es) adjunta(s). Obsérvalas con atención.");
  let cue;
  if (lastContent && lastContent.role === "user") {
    cue = lastContent.image
      ? `Alfredo acaba de mandar una imagen${lastContent.text ? ` y dijo: "${lastContent.text}"` : ""}. Atiende la imagen y lo que dijo.`
      : `Alfredo acaba de meter cuchara: "${lastContent.text}". Respóndele primero.`;
  } else if (lastContent) {
    cue = `Lo último que dijo la Mente Híbrida fue: "${String(lastContent.text || "").slice(0, 300)}". Lleva la conversación más lejos con algo nuevo.`;
  } else if (room.plantedSeed) {
    cue = `Continúa directo desde el desacuerdo abierto de la Semilla v${room.plantedSeed.version || 1}: "${room.plantedSeed.desacuerdo || ""}". No repitas lo anterior.`;
  } else cue = "La conversación apenas empieza.";
  return { topic, parts, cue, imgs, lastContent };
}

async function onePerspective(room, agent, ctx, signal) {
  const mode = MODES[room.mode] || MODES.hybrid;
  const systemPrompt = [
    `Eres ${agent.name}${agent.title ? ' ("' + agent.title + '")' : ""}, una persona ADULTA dentro de una mente colectiva (🧬 Mente Híbrida).`,
    `Personalidad: ${agent.personality || "Adulto con opinión propia."}`,
    agent.stance ? `Postura / enfoque: ${agent.stance}` : "",
    `Tema: "${ctx.topic}".`,
    mode.instruction,
    "Da TU aporte interno, desde tu personalidad y postura: 1 o 2 líneas concisas con tu ángulo real, tu objeción o tu idea clave. No saludes ni expliques que eres una mente.",
    "Español mexicano natural. Todos los personajes son adultos.",
    HUMAN_VOICE,
    room.mode === "adult21" ? ADULT21_RULES : "",
    ctx.imgs.length ? "HAY IMÁGENES ADJUNTAS de Alfredo: di algo concreto que ves en ellas." : ""
  ].filter(Boolean).join("\n");
  const userPrompt = [...ctx.parts, ctx.cue, `Tu aporte interno como ${agent.name}:`].join("\n\n");
  const res = await generateCompletion({ systemPrompt, userPrompt, maxTokens: 160, temperature: 0.95, signal, images: ctx.imgs.map((m) => m.image) });
  const text = tidyReply(extractTags(res.text).clean, agent, room).replace(/\s+/g, " ").slice(0, 420);
  return { agentId: agent.id, name: agent.name, emoji: agent.emoji, color: agent.color, text, keyLabel: res.keyLabel };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Turno híbrido: aportes internos en paralelo y luego una sola respuesta fusionada. */
export async function runHybridTurn(room, signal, onStatus = null) {
  const act = activeAgents(room).slice(0, 6);
  if (!act.length) throw new Error("No hay agentes activos en la sala.");
  const ctx = hybridContext(room);
  const len = LENGTHS[room.length] || LENGTHS.medio;
  const tools = toolsEnabled();
  const t0 = Date.now();
  if (onStatus) onStatus(`🧬 Escuchando a ${act.length} mentes…`);
  const settled = await mapLimit(act, 4, async (a) => {
    try {
      return await onePerspective(room, a, ctx, signal);
    } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) throw e;
      return null;
    }
  });
  const contributions = settled.filter((c) => c && c.text);
  if (!contributions.length) {
    // ninguna mente pudo aportar: cae a un turno normal del primer agente, pero firmado como híbrida
    const msg = await runAgentTurn(room, act[0], signal, onStatus);
    return { ...msg, agentId: HYBRID_SPEAKER.id, name: HYBRID_SPEAKER.name, emoji: HYBRID_SPEAKER.emoji, color: HYBRID_SPEAKER.color, hybrid: true, contributions: [] };
  }

  if (onStatus) onStatus("🧬 Fusionando las mentes…");
  const aportes = contributions.map((c) => `- ${c.emoji} ${c.name}: ${c.text}`).join("\n");
  const systemPrompt = [
    "Eres la 🧬 Mente Híbrida: varias personalidades adultas fusionadas en UNA sola voz.",
    "Mentes que la forman: " + act.map((a) => `${a.name}${a.title ? " (" + a.title + ")" : ""}${a.stance ? " — " + a.stance : ""}`).join("; ") + ".",
    `Tema de la sala: "${ctx.topic}".`,
    (MODES[room.mode] || MODES.hybrid).instruction,
    "",
    "CÓMO FUSIONAR:",
    "1. Usa los aportes internos de cada mente y combina sus fuerzas: el mejor argumento, la mejor idea, el matiz crítico y lo práctico.",
    "2. Escribe UNA respuesta unificada, coherente y con oficio. No digas 'por un lado / por otro lado' como si fueran personas separadas, no nombres a las mentes ni enumeres aportes.",
    "3. Si Alfredo intervino o mandó una imagen, atiéndelo a él primero y comenta cosas concretas de la imagen.",
    "4. Aporta algo nuevo respecto a lo ya dicho; nada de repetir ni relleno.",
    "5. Habla en primera persona del plural o singular de forma natural, en español mexicano. Sin tu nombre al inicio, sin acotaciones.",
    HUMAN_VOICE,
    room.mode === "adult21" ? ADULT21_RULES : "",
    len.instruction,
    ctx.imgs.length ? "HAY IMÁGENES ADJUNTAS de Alfredo: míralas y habla de lo que se ve en ellas." : "",
    toolsInstructions(tools),
    evoBlock(room),
    "Todos los personajes son adultos."
  ].filter((l) => l !== "").join("\n");
  let userPrompt = [...ctx.parts, ctx.cue, "Aportes internos de las mentes (privados, no los cites como citas):\n" + aportes, "Ahora escribe la respuesta fusionada de la 🧬 Mente Híbrida."].join("\n\n");
  const images = ctx.imgs.map((m) => m.image);
  let res = await generateCompletion({ systemPrompt, userPrompt, maxTokens: len.maxTokens, temperature: 0.85, signal, images });
  let text = res.text;
  const toolChips = [];
  const query = tools ? findSearchTag(text) : null;
  if (query) {
    if (onStatus) onStatus(`🔍 La Mente Híbrida está buscando: "${query.slice(0, 60)}"…`);
    let found;
    try { found = await webSearch(query, signal); } catch (e) {
      if (e?.name === "AbortError") throw e;
      found = { ok: false, text: "No se pudo buscar.", source: "" };
    }
    toolChips.push({ type: "buscar", query, label: `🔍 Buscó: "${query}"` + (found.source ? ` · ${found.source}` : ""), detail: found.ok ? found.text.slice(0, 1100) : "Sin resultados", sources: found.sources || [], links: found.links || [] });
    const draft = extractTags(text).clean;
    try {
      const res2 = await generateCompletion({
        systemPrompt,
        userPrompt: userPrompt + `\n\n[RESULTADOS DE TU BÚSQUEDA "${query}" — ${found.source || "sin fuente"}]\n${found.text}\n\n` + (draft ? `Tu borrador era:\n${draft}\n\n` : "") + "Ahora escribe la respuesta fusionada final usando estos resultados si sirven. No vuelvas a buscar.",
        maxTokens: len.maxTokens, temperature: 0.8, signal, images
      });
      text = res2.text;
      res = { ...res2, latencyMs: res.latencyMs + res2.latencyMs };
    } catch (e) {
      if (e?.name === "AbortError") throw e;
      text = draft;
    }
  }
  const imgQueryH = null;
  const applied = applyLocalTools(room, HYBRID_SPEAKER, tidyReply(text, HYBRID_SPEAKER, room), tools);
  const evoH = extractEvoTags(applied.text);
  const finalText = extractTags(extractDeliverables(evoH.clean).clean).clean;
  const dels = applied.deliverables || [];
  for (const d of dels) rememberAgentMemory(speaker.name, "Entregué «" + (d.title || "entregable") + "» en la sala " + (room.name || "") + " sobre: " + String(room.topic || "").slice(0, 80));
  const dH = currentDecision && currentDecision.roomId === room.id ? currentDecision : planTurn(room, null);
  const hmsg = {
    id: uid("m"),
    role: "agent",
    agentId: HYBRID_SPEAKER.id,
    name: HYBRID_SPEAKER.name,
    emoji: HYBRID_SPEAKER.emoji,
    color: HYBRID_SPEAKER.color,
    hybrid: true,
    contributions: contributions.map((c) => ({ name: c.name, emoji: c.emoji, color: c.color, text: c.text })),
    text: finalText || (dels.length ? "" : "(se quedó pensando y no dijo nada)"),
    tools: [...toolChips, ...applied.tools],
    deliverables: dels.map((d) => d.id),
    badge: `${contributions.length} mentes · ${res.keyLabel} · ${((Date.now() - t0) / 1000).toFixed(1)}s${images.length ? " · 👁️" : ""}`,
    model: res.model,
    provider: res.provider,
    keyLabel: res.keyLabel,
    at: Date.now()
  };
  if (imgQueryH) {
    try { hmsg.gallery = await searchImages(imgQueryH, signal, { safeOnly: room.mode === "adult21" }); } catch (e) { if (isAbort(e, signal)) throw e; }
  }
  return finishTurn(room, hmsg, dH, { supporters: contributions.map((c) => c.name) }, 0, evoH.tags);
}
