// Sala IA — Persistencia en localStorage (salas, historial, agentes). Nunca guarda llaves aquí.
import { ROOM_PRESETS } from "./templates.js";

const STATE_KEY = "sala_ia_state_v1";
export const MAX_MESSAGES_PER_ROOM = 600;
export const MAX_AGENTS = 6;

export function uid(prefix = "id") {
  return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function makeAgent(a) {
  return {
    id: uid("ag"),
    name: a.name || "Agente",
    title: a.title || "",
    emoji: a.emoji || "🙂",
    color: a.color || "#38bdf8",
    stance: a.stance || "",
    personality: a.personality || "",
    cynicism: Math.min(100, Math.max(0, Number.isFinite(a.cynicism) ? a.cynicism : 50)),
    avatar: typeof a.avatar === "string" && a.avatar.startsWith("data:image/") ? a.avatar : "",
    muted: false
  };
}

export function createRoomFromPreset(presetId, customName = "") {
  const preset = ROOM_PRESETS[presetId] || ROOM_PRESETS.blanco;
  const now = Date.now();
  return {
    id: uid("sala"),
    name: customName || preset.name,
    presetId: preset.id,
    emoji: preset.emoji,
    topic: preset.topic || "",
    mode: preset.mode || "libre",
    order: "round",
    delay: 3,
    length: preset.length || "corto",
    agents: preset.agents.map(makeAgent),
    messages: [],
    summary: "",
    summaryUpto: 0,
    board: [],
    votes: [],
    tasks: [],
    taskSeq: 0,
    deliverables: [],
    plantedSeed: null,
    turns: 0,
    rrIndex: 0,
    createdAt: now,
    updatedAt: now
  };
}

export function newAgentFrom(data = {}) {
  return makeAgent(data);
}

function defaultState() {
  const room = createRoomFromPreset("blanco");
  return { version: 1, activeRoomId: room.id, rooms: [room], seeds: [], ensayos: [], caminos: [] };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return defaultState();
    const s = JSON.parse(raw);
    if (!s || !Array.isArray(s.rooms) || s.rooms.length === 0) return defaultState();
    for (const r of s.rooms) {
      r.agents = Array.isArray(r.agents) ? r.agents : [];
      for (const a of r.agents) if (typeof a.avatar !== "string" || !a.avatar.startsWith("data:image/")) a.avatar = "";
      r.messages = Array.isArray(r.messages) ? r.messages : [];
      r.delay = [2, 3, 4, 7, 12].includes(Number(r.delay)) ? Number(r.delay) : 3;
      r.length = ["corto", "medio", "largo"].includes(r.length) ? r.length : "medio";
      r.order = r.order === "dynamic" ? "dynamic" : "round";
      r.turns = Number(r.turns) || 0;
      r.rrIndex = Number(r.rrIndex) || 0;
      r.summary = r.summary || "";
      r.summaryUpto = Number(r.summaryUpto) || 0;
      r.board = Array.isArray(r.board) ? r.board : [];
      r.votes = Array.isArray(r.votes) ? r.votes : [];
      r.tasks = Array.isArray(r.tasks) ? r.tasks : [];
      r.deliverables = Array.isArray(r.deliverables) ? r.deliverables : [];
      r.plantedSeed = r.plantedSeed && typeof r.plantedSeed === "object" ? r.plantedSeed : null;
      r.taskSeq = Math.max(Number(r.taskSeq) || 0, ...r.tasks.map((t) => Number(t.n) || 0));
    }
    s.seeds = Array.isArray(s.seeds) ? s.seeds : [];
    s.ensayos = Array.isArray(s.ensayos) ? s.ensayos : [];
    s.caminos = Array.isArray(s.caminos) ? s.caminos : [];
    for (const c of s.caminos) if (c && c.status === "corriendo") { c.status = "detenido"; c.note = c.note || "Se quedó a medias."; }
    if (!s.rooms.some((r) => r.id === s.activeRoomId)) s.activeRoomId = s.rooms[0].id;
    return s;
  } catch {
    return defaultState();
  }
}

function allImageMessages(state) {
  const out = [];
  for (const r of state.rooms) for (const m of r.messages) if (m.image) out.push(m);
  return out.sort((a, b) => (a.at || 0) - (b.at || 0));
}

export function saveState(state) {
  const trySave = () => {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  };
  if (trySave()) return true;
  // Si se llena el almacenamiento: primero quita las imágenes más viejas (el texto se conserva)
  for (const m of allImageMessages(state)) {
    delete m.image;
    m.imageDropped = true;
    if (trySave()) return true;
  }
  // Luego recorta mensajes viejos de salas no activas
  for (const r of state.rooms) {
    if (r.id !== state.activeRoomId && r.messages.length > 60) r.messages = r.messages.slice(-60);
  }
  if (trySave()) return true;
  // Último recurso: recorta la sala activa por la mitad
  const active = getActiveRoom(state);
  if (active && active.messages.length > 40) active.messages = active.messages.slice(-Math.floor(active.messages.length / 2));
  if (trySave()) return true;
  // Si aún no cabe: libera las fotos de perfil (los agentes vuelven a su emoji)
  for (const r of state.rooms) for (const a of r.agents || []) {
    if (a.avatar) {
      a.avatar = "";
      if (trySave()) return true;
    }
  }
  return trySave();
}

export function getActiveRoom(state) {
  return state.rooms.find((r) => r.id === state.activeRoomId) || state.rooms[0];
}

export function trimRoom(room) {
  if (room.messages.length > MAX_MESSAGES_PER_ROOM) {
    const cut = room.messages.length - MAX_MESSAGES_PER_ROOM;
    room.messages = room.messages.slice(cut);
    room.summaryUpto = Math.max(0, room.summaryUpto - cut);
  }
}

export function exportBackup(state) {
  return JSON.stringify(
    { app: "sala-ia", version: 1, exportedAt: new Date().toISOString(), state },
    null,
    2
  );
}

export function importBackup(text) {
  const data = JSON.parse(text);
  const s = data && data.state ? data.state : data;
  if (!s || !Array.isArray(s.rooms) || s.rooms.length === 0) throw new Error("El archivo no parece un respaldo de Sala IA.");
  // Limpieza defensiva: jamás importar llaves
  delete s.keys;
  delete s.apiKeys;
  for (const r of s.rooms) {
    if (!r.id) r.id = uid("sala");
    r.agents = Array.isArray(r.agents) ? r.agents : [];
    r.messages = Array.isArray(r.messages) ? r.messages : [];
    r.plantedSeed = r.plantedSeed && typeof r.plantedSeed === "object" ? r.plantedSeed : null;
  }
  s.seeds = Array.isArray(s.seeds) ? s.seeds : [];
  s.ensayos = Array.isArray(s.ensayos) ? s.ensayos : [];
    s.caminos = Array.isArray(s.caminos) ? s.caminos : [];
    for (const c of s.caminos) if (c && c.status === "corriendo") { c.status = "detenido"; c.note = c.note || "Se quedó a medias."; }
  if (!s.rooms.some((r) => r.id === s.activeRoomId)) s.activeRoomId = s.rooms[0].id;
  localStorage.setItem(STATE_KEY, JSON.stringify(s));
  return s;
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return "";
  }
}

export function roomToText(room, markdown = true) {
  const lines = [];
  const h = markdown ? "# " : "";
  lines.push(`${h}${room.emoji || "💬"} ${room.name} — Sala IA`);
  lines.push(`Tema: ${room.topic || "(sin tema)"}`);
  lines.push(`Agentes: ${room.agents.map((a) => a.name + (a.title ? " (" + a.title + ")" : "")).join(", ")}`);
  lines.push(`Exportado: ${fmtTime(Date.now())}`);
  lines.push("");
  for (const m of room.messages) {
    if (m.role === "system") {
      lines.push(markdown ? `_${m.text}_` : `-- ${m.text} --`);
    } else if (m.role === "user") {
      const img = m.image || m.imageDropped ? " [📷 imagen]" : "";
      lines.push((markdown ? `**🙋 Alfredo:** ${m.text}` : `Alfredo: ${m.text}`) + img);
    } else {
      const who = `${m.emoji || ""} ${m.name}`.trim();
      lines.push(markdown ? `**${who}:** ${m.text}` : `${who}: ${m.text}`);
    }
    if (m.role === "agent" && Array.isArray(m.tools)) {
      for (const t of m.tools) lines.push(`  ${t.label}${t.detail ? " — " + t.detail : ""}${t.query ? ` “${t.query}”` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/* 🧠 Memoria viva de agentes: cada agente recuerda entre salas y sesiones.
   Vive en su propia llave local; no toca el estado ni el respaldo de salas. */
const AGENT_MEMORY_KEY = "sala-ia-agent-memory-v1";
export function recallAgentMemory(name) {
  try {
    const all = JSON.parse(localStorage.getItem(AGENT_MEMORY_KEY) || "{}");
    const list = all[String(name || "").toUpperCase()];
    return Array.isArray(list) ? list.slice(-8) : [];
  } catch { return []; }
}
export function rememberAgentMemory(name, note) {
  const clean = String(note || "").replace(/\s+/g, " ").trim().slice(0, 220);
  if (!clean) return;
  try {
    const all = JSON.parse(localStorage.getItem(AGENT_MEMORY_KEY) || "{}");
    const key = String(name || "").toUpperCase();
    const list = Array.isArray(all[key]) ? all[key] : [];
    if (!list.includes(clean)) list.push(clean);
    all[key] = list.slice(-30);
    localStorage.setItem(AGENT_MEMORY_KEY, JSON.stringify(all));
  } catch { /* sin espacio: la memoria viva es un extra, nunca rompe la sala */ }
}
export function agentMemoryStats() {
  try {
    const all = JSON.parse(localStorage.getItem(AGENT_MEMORY_KEY) || "{}");
    return Object.entries(all).map(([name, list]) => ({ name, notes: Array.isArray(list) ? list.length : 0 }));
  } catch { return []; }
}

export function forgetAgentMemory(name) {
  try {
    const all = JSON.parse(localStorage.getItem(AGENT_MEMORY_KEY) || "{}");
    delete all[String(name || "").toUpperCase()];
    localStorage.setItem(AGENT_MEMORY_KEY, JSON.stringify(all));
  } catch { /* nada que olvidar */ }
}
