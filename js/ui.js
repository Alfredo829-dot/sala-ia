// Sala IA v4.9 — Casa ordenada: menú general, crear, biblioteca y ajustes por alcance.
import {
  loadApiKeys, saveApiKeys, countConfiguredKeys, testAllKeys, loadApiPrefs, saveApiPrefs, OPENROUTER_DEFAULT_MODEL
} from "./api.js";
import {
  loadState, saveState, getActiveRoom, createRoomFromPreset, newAgentFrom, trimRoom,
  exportBackup, importBackup, roomToText, uid, MAX_AGENTS, agentMemoryStats, recallAgentMemory, forgetAgentMemory
} from "./store.js";
import { ROOM_PRESETS, MODES, LENGTHS, DELAYS, STARTER_TOPICS, AGENT_COLORS, AGENT_EMOJIS } from "./templates.js";
import { activeAgents, pickNextSpeaker, runAgentTurn, runHybridTurn, HYBRID_SPEAKER, planTurn } from "./engine.js";
import {
  getEvolution, LEVELS, levelLabel, getOps, modelTable, costSummary, CAP_LABEL, genomeList, architectureCompare,
  applyProposal, discardProposal, revertToVersion, saveVersion, addProposal, recordUserIntervention, noteTurnError, omegaView
} from "./evolution.js";
import { toolsEnabled, setToolsEnabled, voteTally, pizarraCount, pizarraSummaryText, addTasksFromText, pendingTasks, recolectarUrl, compactarTexto, archivoGuardar, archivoListar } from "./tools.js";
import {
  openViewer, compressWithLib, snapshotImages, backupImagesToIdb, restoreImagesFromIdb, pruneIdbImages, idbImageStats,
  searchHistory, renderMarkdownSafe, shareText, shareFile
} from "./extras.js";
import {
  ensureSeeds, getSeedById, getChainVersions, getSeedChains, findMatchingSeed,
  realMessagesOf, createSeedFromRoom, makePlantedPayload, compareSeeds, seedToText
} from "./seeds.js";
import {
  castRoles, ensureEnsayos, getEnsayo, hasKeys as ensayoHasKeys, actorReply, closeEnsayo, newEnsayo, ensayoToText
} from "./ensayo.js";
import {
  ensureCaminos, getCamino, newCamino, runCamino, recalcCamino, localRefusal, hasKeys as caminoHasKeys,
  bestPathLines, caminoToText, pathProbability, formulaText, clampChance, clampWeight, fmtNum, defaultFactors,
  PROB_LABEL, MAX_ADVANCES, MAX_BACKTRACKS, ASSUME_NOTE, EXTRA_FORMULAS, computeExtra, combinedProbability,
  buildKit, localKit, kitToText
} from "./camino.js";

const state = loadState();
let deferredInstallPrompt = null;
let sheetKind = null; // home | create | library | general | room-settings | room-menu | pizarra | evo | ensayo | camino
let sheetTab = "salas";
let lastSheetFocus = null;
let lastModalFocus = null;
let createDraft = { topic: "", preset: "blanco" };
let ensayoView = "new"; // new | library | detail
let caminoView = "new"; // new | library | detail
let pendingImage = null; // dataURL comprimida
let seedBusy = false;
let seedOpenChain = null;
let seedCompare = null; // { chainId, aId, bId }
let ensayoBusy = false;
let ensayoCurrentId = null; // ensayo abierto en la vista
let ensayoStatus = "";
let ensayoDraft = "";
let ensayoReplyDraft = "";
let caminoBusy = false;
let caminoCurrentId = null;
let caminoRunningId = null;
let caminoAbort = null;
let caminoStatus = "";
let caminoDraft = { meta: "", punto: "", contexto: "", factors: [] };
let lastEmptySuggestId = null;

const loop = {
  status: "idle", // idle | running | paused
  busy: false,
  abort: null,
  timer: null,
  runId: 0,
  forcedNext: null,
  thinking: null,
  statusText: "",
  errorStreak: 0
};
let stickToBottom = true;
let unseenNew = 0;

const $ = (sel, root = document) => root.querySelector(sel);
const room = () => getActiveRoom(state);
let idbTimer = null;
const persist = () => {
  const snap = snapshotImages(state); // antes de guardar: localStorage puede borrar fotos si se llena
  const ok = saveState(state);
  // v4.3: copia de fotos en IndexedDB; si localStorage borró fotos por falta de espacio, se recuperan
  clearTimeout(idbTimer);
  idbTimer = setTimeout(async () => {
    await backupImagesToIdb(state, snap);
    const n = await restoreImagesFromIdb(state);
    if (n) { renderAgentBar(); rerenderMessages(); }
  }, 400);
  return ok;
};

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toast(msg, kind = "") {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function fmtDate(ts) {
  try {
    return new Date(ts).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/* ---------------- Modal ---------------- */
function openModal(html) {
  const m = $("#modal");
  lastModalFocus = document.activeElement;
  m.innerHTML = html;
  m.classList.remove("hidden");
  $("#modal-backdrop").classList.remove("hidden");
  requestAnimationFrame(() => {
    const first = m.querySelector("input, textarea, select, button");
    if (first) first.focus();
  });
}
function closeModal() {
  $("#modal").classList.add("hidden");
  $("#modal-backdrop").classList.add("hidden");
  if (lastModalFocus && document.contains(lastModalFocus)) lastModalFocus.focus();
  lastModalFocus = null;
}



/* ---------------- 🧭 El Camino (v4.6) ---------------- */
function openCamino(view = "new") {
  caminoView = view;
  if (view === "new") caminoCurrentId = null;
  if (loop.status === "running") toast("La sala está platicando. Toca ⏸ Pausar o ⏹ Detener y luego abre 🧭 El Camino.");
  openSheet("camino");
}

function captureCaminoDrafts() {
  const m = $("#camino-meta"); if (m) caminoDraft.meta = m.value;
  const p = $("#camino-punto"); if (p) caminoDraft.punto = p.value;
  const x = $("#camino-contexto"); if (x) caminoDraft.contexto = x.value;
  const df = readCaminoFactorInputs("draft");
  if (df) caminoDraft.factors = df;
}

function readCaminoFactorInputs(scope) {
  const box = document.querySelector('[data-cam-factors="' + scope + '"]');
  if (!box) return null;
  const rows = [...box.querySelectorAll(".cam-factor")];
  return rows.map((row) => ({
    name: String(row.querySelector('[data-f="name"]')?.value || "").trim().slice(0, 80),
    weight: clampWeight(row.querySelector('[data-f="weight"]')?.value, 1),
    chance: clampChance(row.querySelector('[data-f="chance"]')?.value, 0.5),
    source: row.dataset.source || "tuyo"
  })).filter((f) => f.name);
}

function camStatusLabel(c) {
  return ({ corriendo: "⏳ armando", llegado: "🎯 llegó a la meta", limite: "⛔ no llegó (tope)", detenido: "⏹ detenido", rechazado: "🚫 rechazado", error: "⚠️ se cortó" })[c.status] || c.status;
}

function camFactorsHtml(c, scope, editable) {
  const fs = c.factors || [];
  const src = c.factorsSource === "propuesto" ? "🤖 Propuestos por la IA (son propuesta, no datos). Lo que tú cambies es lo que usa la fórmula."
    : c.factorsSource === "plantilla" ? "📋 Factores de plantilla (sin IA). Cámbialos por los que de verdad importan para tu meta."
    : "✍️ Tus factores.";
  let h = '<div class="card cam-factors" data-cam-factors="' + scope + '"><h3 style="margin:0 0 4px">⚖️ Factores que importan</h3><div class="small muted">' + esc(src) + '</div>';
  h += '<div class="cam-fhead"><span>Factor</span><span>Peso</span><span>Chance</span></div>';
  fs.forEach((f, i) => {
    h += '<div class="cam-factor" data-source="' + esc(f.source || "tuyo") + '">' +
      (editable ? '<input class="text-input" data-f="name" maxlength="80" value="' + esc(f.name) + '" />' : '<div class="cam-fname">' + esc(f.name) + '</div>') +
      (editable ? '<input class="text-input" data-f="weight" type="number" inputmode="decimal" min="0" max="10" step="0.5" value="' + esc(fmtNum(f.weight)) + '" />' : '<div>' + esc(fmtNum(f.weight)) + '</div>') +
      (editable ? '<input class="text-input" data-f="chance" type="number" inputmode="decimal" min="0" max="1" step="0.05" value="' + esc(fmtNum(f.chance)) + '" />' : '<div>' + esc(fmtNum(f.chance)) + '</div>') +
      '</div>';
  });
  h += '<div class="small muted" style="margin-top:6px">Peso = qué tanto importa (0 a 10). Chance = qué tan probable es que ayude (0 a 1; también puedes poner 60 para 60%).</div>';
  if (editable) {
    h += '<div class="row ens-actions">' +
      (scope === "draft" ? '<button class="btn btn-sm" data-action="camino-draft-add">➕ Agregar factor</button>'
        : '<button class="btn btn-sm" data-action="camino-add-factor" data-id="' + esc(c.id) + '">➕ Agregar factor</button>' +
          '<button class="btn btn-sm btn-primary" data-action="camino-save-factors" data-id="' + esc(c.id) + '">💾 Guardar y recalcular</button>') +
      '</div>';
  }
  h += '</div>';
  return h;
}

function camScoreHtml(score) {
  return '<div class="cam-formula">' + esc(score && score.text ? score.text : formulaText(score)) + '</div>';
}

function camLogHtml(c) {
  let h = "";
  for (const e of c.log || []) {
    if (e.kind === "factors") continue;
    if (e.kind === "start") h += '<div class="cam-step start"><div class="cam-tag">📍 Inicio</div><div class="ens-text">' + esc(e.text) + '</div></div>';
    else if (e.kind === "advance") h += '<div class="cam-step adv"><div class="cam-tag">➡️ Paso ' + e.n + ' · avanzó</div><div class="ens-text">' + esc(e.text) + '</div>' + (e.why ? '<div class="cam-why">' + esc(e.why) + '</div>' : "") + (e.score ? camScoreHtml(e.score) : "") + '</div>' + ((e.bayes || []).length ? '<div class="cam-bayes"><b>🧮 Bayes (' + (e.kind === "blocked" ? "evidencia: se atoró" : "evidencia: avanzó") + ')</b>' + e.bayes.map((b) => '<div class="cam-formula">' + esc(b.text) + '</div>').join("") + '</div>' : "");
    else if (e.kind === "blocked") h += '<div class="cam-step blocked"><div class="cam-tag">🚧 Se atoró · ya no pudo pasar</div><div class="ens-text">' + esc(e.text) + '</div></div>' + ((e.bayes || []).length ? '<div class="cam-bayes"><b>🧮 Bayes (evidencia: se atoró)</b>' + e.bayes.map((b) => '<div class="cam-formula">' + esc(b.text) + '</div>').join("") + '</div>' : "");
    else if (e.kind === "back") h += '<div class="cam-step back"><div class="cam-tag">↩️ Se regresó a ' + (e.n === 0 ? "Inicio" : "Paso " + e.n) + '</div><div class="ens-text">' + esc(e.text) + '</div>' + (e.why ? '<div class="cam-why">' + esc(e.why) + '</div>' : "") + '</div>';
    else if (e.kind === "variants") {
      h += '<div class="cam-step vars"><div class="cam-tag">🔀 3 variantes desde ' + (e.n === 0 ? "Inicio" : "Paso " + e.n) + '</div>';
      (e.variants || []).forEach((v, k) => {
        const chosen = e.chosen === k + 1;
        h += '<div class="cam-var' + (chosen ? " chosen" : "") + '"><div class="cam-var-head">' + (chosen ? "✅ " : "") + (k + 1) + ") " + (v.ok ? "👍 deja seguir" : "❌ no deja seguir") + (chosen ? " · ESCOGIDA" : "") + '</div>' +
          '<div class="ens-text">' + esc(v.text) + '</div>' + (v.why ? '<div class="cam-why">' + esc(v.why) + '</div>' : "") + (v.score ? camScoreHtml(v.score) : "") + '</div>';
      });
      if (e.why) h += '<div class="cam-why"><b>Por qué:</b> ' + esc(e.why) + '</div>';
      if (e.bestNow && e.chosen && e.bestNow !== e.chosen) h += '<div class="cam-why">✏️ Con tus números actuales, la más alta que deja seguir sería la ' + e.bestNow + '. El camino se armó con los números de ese momento.</div>';
      if (e.total) h += '<div class="cam-bayes"><b>🌐 Probabilidad total de seguir desde aquí</b><div class="cam-formula">' + esc(e.total.text) + '</div></div>';
      h += '</div>';
    }
    else if (e.kind === "pick") h += '<div class="cam-step pick"><div class="cam-tag">✅ Se quedó con la variante ' + e.variant + ' · Paso ' + e.n + '</div><div class="ens-text">' + esc(e.text) + '</div>' + (e.why ? '<div class="cam-why">' + esc(e.why) + '</div>' : "") + (e.score ? camScoreHtml(e.score) : "") + '</div>' + ((e.bayes || []).length ? '<div class="cam-bayes"><b>🧮 Bayes (' + (e.kind === "blocked" ? "evidencia: se atoró" : "evidencia: avanzó") + ')</b>' + e.bayes.map((b) => '<div class="cam-formula">' + esc(b.text) + '</div>').join("") + '</div>' : "");
    else if (e.kind === "goal") h += '<div class="cam-step goal"><div class="cam-tag">🎯 Llegó a la meta</div><div class="ens-text">' + esc(e.text) + '</div></div>';
    else if (e.kind === "refuse") h += '<div class="cam-step blocked"><div class="cam-tag">🚫 No se puede</div><div class="ens-text">' + esc(e.text) + '</div></div>';
  }
  return h;
}

function camCardHtml(c) {
  return '<div class="card ens-card"><b class="ens-plan-title">🧭 ' + esc(String(c.meta || "").slice(0, 70)) + (String(c.meta || "").length > 70 ? "…" : "") + '</b>' +
    '<div class="small muted">' + esc(fmtDate(c.createdAt)) + ' · ' + camStatusLabel(c) + (c.method === "local" ? " · sin IA" : "") + '</div>' +
    '<div class="row ens-actions"><button class="btn btn-sm btn-primary" data-action="camino-open" data-id="' + esc(c.id) + '">👀 Ver</button>' +
    '<button class="btn btn-sm" data-action="camino-copy" data-id="' + esc(c.id) + '">📋 Copiar</button>' +
    '<button class="btn btn-sm" data-action="camino-share" data-id="' + esc(c.id) + '">📤 Compartir</button>' +
    '<button class="btn btn-sm btn-danger" data-action="camino-del" data-id="' + esc(c.id) + '">🗑️</button></div></div>';
}

function caminoSheetHtml() {
  const list = ensureCaminos(state).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const cur = caminoCurrentId ? getCamino(state, caminoCurrentId) : null;
  let body = "";
  if (!cur) {
    const noKeys = caminoHasKeys() ? "" : '<div class="ens-nokeys">🔑 No tienes llaves puestas. El camino será una plantilla marcada <b>(sin IA)</b>, pero sí puedes poner tus factores y la fórmula se calcula aquí mismo.</div>';
    body += '<div class="card cam-hero"><h3 style="margin:0 0 6px">🧭 El Camino</h3>' +
      '<p class="small muted" style="margin:0 0 8px">Pon tu meta y en qué punto estás, de cualquier tema. La sala arma el camino paso a paso. Si se atora, se regresa al último punto que sí funcionó, saca 3 variantes, se queda con la que deja seguir y tiene más probabilidad, y sigue hasta la meta.</p>' +
      noKeys +
      '<label class="cam-label">🎯 Meta</label><textarea id="camino-meta" class="text-input ens-input" rows="2" maxlength="800" placeholder="Ej. Sacar mi rola y que la escuche gente">' + esc(caminoDraft.meta) + '</textarea>' +
      '<label class="cam-label">📍 ¿En qué punto estás?</label><textarea id="camino-punto" class="text-input ens-input" rows="2" maxlength="800" placeholder="Ej. Tengo la letra pero no tengo beat">' + esc(caminoDraft.punto) + '</textarea>' +
      '<label class="cam-label">🗒️ Contexto (opcional)</label><textarea id="camino-contexto" class="text-input ens-input" rows="2" maxlength="800" placeholder="Algo que ayude: tiempo, dinero, con quién...">' + esc(caminoDraft.contexto) + '</textarea>' +
      '<details class="cam-draft-factors"><summary>⚖️ Factores (opcional: si los dejas vacíos, se proponen solos)</summary>' +
      camFactorsHtml({ factors: caminoDraft.factors, factorsSource: "tuyo" }, "draft", true) + '</details>' +
      '<button class="btn btn-primary btn-full" data-action="camino-start" ' + (caminoBusy ? "disabled" : "") + '>🧭 Armar camino</button></div>';
    if (caminoView === "library") { body = '<div class="row between section-head"><h3>📚 Caminos guardados (' + list.length + ')</h3><button class="btn btn-sm btn-primary" data-action="create-camino">➕ Nuevo</button></div>' + (list.length ? list.map(camCardHtml).join("") : '<div class="card"><div class="small muted">Todavía no hay caminos.</div></div>'); }
  } else {
    const c = cur;
    const running = caminoBusy && caminoRunningId === c.id;
    body += '<div class="sheet-back-row"><button class="btn btn-sm" data-action="open-library" data-tab="caminos">← Biblioteca</button><button class="btn btn-sm" data-action="camino-new">➕ Nuevo</button></div>';
    body += '<div class="card cam-hero"><h3 style="margin:0">🧭 Camino</h3>' +
      '<div class="ens-plan"><b>🎯 Meta:</b><div class="ens-text">' + esc(c.meta) + '</div></div>' +
      '<div class="ens-plan"><b>📍 Punto actual:</b><div class="ens-text">' + esc(c.punto) + '</div></div>' +
      (c.contexto ? '<div class="ens-plan"><b>🗒️ Contexto:</b><div class="ens-text">' + esc(c.contexto) + '</div></div>' : "") +
      (c.method === "local" ? '<div class="ens-nokeys">🔑 Este camino es <b>(sin IA)</b>: es una plantilla de ejemplo, no razonó sobre tu meta. La fórmula de abajo sí se calcula con tus factores.</div>' : "") +
      '<div class="small muted" style="margin-top:6px">' + camStatusLabel(c) + ' · Avances ' + c.advances + '/' + MAX_ADVANCES + ' · Regresos ' + c.backtracks + '/' + MAX_BACKTRACKS + '</div>' +
      (running ? '<button class="btn btn-danger btn-full" data-action="camino-stop">⏹ Detener</button>' : "") + '</div>';
    if ((c.factors || []).length) body += camFactorsHtml(c, "saved", !running);
    body += '<div class="card ens-stage"><b>🛤️ Ruta</b>' + camLogHtml(c) + (running ? '<div class="ens-status">⏳ ' + esc(caminoStatus || "Armando el camino…") + '</div>' : "") + '</div>';
    if (!running && c.status !== "rechazado") {
      const pp = c.pathProb || pathProbability(c);
      body += '<div class="card cam-best"><h3 style="margin:0 0 6px">🏁 Mejor camino</h3>' +
        bestPathLines(c).map((x) => '<div class="ens-text">' + esc(x) + '</div>').join("") +
        (c.result ? '<div class="ens-plan"><b>Resultado:</b><div class="ens-text">' + esc(c.result) + '</div></div>' : "") +
        (c.note ? '<div class="cam-why">' + esc(c.note) + '</div>' : "") +
        '<div class="cam-prob"><b>🎲 Probabilidad del camino</b><div class="cam-formula">' + esc(pp.text) + '</div>' +
        '<div class="small muted">Cada paso es P(paso | camino hasta aquí): su probabilidad después de actualizar los factores con Bayes según lo que avanzó o se atoró. El camino multiplica esas probabilidades (intersección vía condicional).</div>' +
        '<div class="small muted">' + esc(ASSUME_NOTE) + '</div>' +
        (function () { const cb = combinedProbability(c); return cb.text ? '<div class="cam-prob"><b>🧩 Probabilidad combinada</b><div class="cam-formula">' + esc(cb.text) + '</div></div>' : ""; })() +
        '<div class="cam-label-prob">' + esc(PROB_LABEL) + '</div></div>' +
      '</div>' + camKitHtml(c) + camExtrasHtml(c) + '<div class="card"><div class="row ens-actions"><button class="btn btn-sm" data-action="camino-copy" data-id="' + esc(c.id) + '">📋 Copiar</button>' +
        '<button class="btn btn-sm" data-action="camino-share" data-id="' + esc(c.id) + '">📤 Compartir</button>' +
        '<button class="btn btn-sm btn-danger" data-action="camino-del" data-id="' + esc(c.id) + '">🗑️ Borrar</button></div></div>';
    }
  }
  return sheetShell("🧭 El Camino", null, body);
}

async function startCamino() {
  if (caminoBusy) return;
  captureCaminoDrafts();
  const meta = String(caminoDraft.meta || "").trim();
  const punto = String(caminoDraft.punto || "").trim();
  if (meta.length < 3) { toast("Escribe tu meta.", "bad"); return; }
  if (punto.length < 3) { toast("Escribe en qué punto estás.", "bad"); return; }
  const c = newCamino(meta, punto, caminoDraft.contexto);
  const draftF = (caminoDraft.factors || []).filter((f) => f && f.name);
  if (draftF.length) { c.factors = draftF.map((f) => ({ ...f, source: "tuyo" })); c.factorsSource = "tuyo"; }
  const local = localRefusal(meta, punto, caminoDraft.contexto);
  ensureCaminos(state).unshift(c);
  if (state.caminos.length > 40) state.caminos = state.caminos.slice(0, 40);
  caminoCurrentId = c.id;
  caminoRunningId = c.id;
  caminoDraft = { meta: "", punto: "", contexto: "", factors: [] };
  persist();
  if (local) {
    c.log.push({ kind: "refuse", text: local });
    c.status = "rechazado"; c.note = local; c.finishedAt = Date.now();
    caminoRunningId = null;
    persist(); renderSheet();
    return;
  }
  caminoBusy = true;
  caminoAbort = new AbortController();
  caminoStatus = "⚖️ Buscando los factores que importan…";
  renderSheet();
  try {
    await runCamino(c, {
      signal: caminoAbort.signal,
      onUpdate: () => {
        caminoStatus = "🧭 Armando el camino… (avances " + c.advances + "/" + MAX_ADVANCES + ", regresos " + c.backtracks + "/" + MAX_BACKTRACKS + ")";
        persist();
        if (sheetKind === "camino") renderSheet();
      }
    });
  } catch {
    c.status = "error";
    c.note = "Algo falló al armar el camino.";
  } finally {
    caminoBusy = false;
    caminoRunningId = null;
    caminoAbort = null;
    persist();
    if (sheetKind === "camino") renderSheet();
    if (c.status === "llegado") toast("🎯 El camino llegó a la meta.", "ok");
  }
}



/* ---------------- v4.8: 🧰 prompts, códigos y herramientas del Camino ---------------- */
let caminoKitBusy = false;
function camKitPartHtml(c, p, key) {
  if (!p) return "";
  const id = esc(c.id);
  let h = '<div class="cam-kit-part">';
  h += '<div class="cam-kit-h">✍️ Prompts</div>';
  (p.prompts || []).forEach((x, k) => {
    h += '<div class="cam-kit-prompt"><div class="ens-text">' + esc(x) + '</div>' +
      '<button class="btn btn-sm" data-action="camino-kit-copy" data-id="' + id + '" data-step="' + key + '" data-piece="prompt" data-k="' + k + '">📋 Copiar prompt</button></div>';
  });
  if (!(p.prompts || []).length) h += '<div class="small muted">No hay prompts para este paso.</div>';
  h += '<div class="cam-kit-h">💻 Código</div>';
  if (p.needsCode && p.code) {
    h += '<pre class="cam-code"><code>' + esc(p.code) + '</code></pre>' +
      (p.codeNote ? '<div class="cam-why">' + esc(p.codeNote) + '</div>' : "") +
      '<button class="btn btn-sm" data-action="camino-kit-copy" data-id="' + id + '" data-step="' + key + '" data-piece="code">📋 Copiar código</button>';
  } else {
    h += '<div class="small muted cam-nocode">' + esc(p.codeNote || "Este paso no necesita código.") + '</div>';
  }
  h += '<div class="cam-kit-h">🧰 Herramientas</div>';
  if ((p.tools || []).length) {
    h += '<div class="cam-tools">' + p.tools.map((t) => '<div class="cam-tool">• <b>' + esc(t.name) + '</b>' + (t.why ? ' — ' + esc(t.why) : "") + '</div>').join("") + '</div>';
  } else h += '<div class="small muted">Sin herramientas anotadas.</div>';
  h += '</div>';
  return h;
}
function camKitHtml(c) {
  const k = c.kit;
  const id = esc(c.id);
  if (caminoKitBusy) return '<div class="card cam-kit"><h3 style="margin:0 0 6px">🧰 Prompts, códigos y herramientas</h3><div class="ens-status">⏳ Juntando los prompts, códigos y herramientas…</div></div>';
  if (!k) {
    return '<div class="card cam-kit"><h3 style="margin:0 0 6px">🧰 Prompts, códigos y herramientas</h3>' +
      '<div class="small muted">Este camino se armó antes de esta función. Tócale para sacar los prompts, códigos y herramientas de cada paso.</div>' +
      '<button class="btn btn-primary btn-full" data-action="camino-kit" data-id="' + id + '">🧰 Sacar prompts, códigos y herramientas</button></div>';
  }
  let h = '<div class="card cam-kit"><h3 style="margin:0 0 6px">🧰 Prompts, códigos y herramientas del proceso' + (k.source === "local" ? " (sin IA)" : "") + '</h3>';
  if (k.source === "local") h += '<div class="ens-nokeys">🔑 Esto es <b>(sin IA)</b>' + (k.why ? ": " + esc(k.why) : "") + ' Son prompts de plantilla y herramientas según el tema; no se revisó a fondo tu caso. Con llaves gratis en ⚙️ Ajustes → 🔑 Llaves sale hecho para tu meta.</div>';
  h += '<div class="small muted">Para cada paso del mejor camino: prompts para pegar en una IA, el código solo si el paso lo necesita, y herramientas gratis para usar desde el cel.</div>';
  (k.steps || []).forEach((st, idx) => {
    h += '<details class="cam-kit-step"' + (idx === 0 ? " open" : "") + '><summary>' + st.n + ". " + esc(st.text) + '</summary>' + camKitPartHtml(c, st, String(idx)) + '</details>';
  });
  if (k.summary) h += '<details class="cam-kit-step cam-kit-sum" open><summary>📦 Resumen de todo el camino</summary>' + camKitPartHtml(c, k.summary, "sum") + '</details>';
  h += '<div class="row ens-actions"><button class="btn btn-sm" data-action="camino-kit-copy" data-id="' + id + '" data-piece="all">📋 Copiar todo</button>' +
    '<button class="btn btn-sm" data-action="camino-kit" data-id="' + id + '">🔄 Volver a sacar</button></div></div>';
  return h;
}
async function makeCaminoKit(id) {
  const c = getCamino(state, id);
  if (!c || caminoKitBusy || caminoBusy) return;
  caminoKitBusy = true;
  renderSheet();
  try { await buildKit(c, null); } catch { try { c.kit = localKit(c, "No se pudo armar con IA."); } catch {} }
  caminoKitBusy = false;
  persist();
  if (sheetKind === "camino") renderSheet();
  toast(c.kit && c.kit.source === "local" ? "🧰 Listo (sin IA)." : "🧰 Prompts, códigos y herramientas listos.", "ok");
}
function camKitCopyText(c, step, piece, k) {
  if (piece === "all") return kitToText(c);
  const kit = c.kit;
  if (!kit) return "";
  const part = step === "sum" ? kit.summary : (kit.steps || [])[Number(step)];
  if (!part) return "";
  if (piece === "code") return part.code || "";
  if (piece === "prompt") return (part.prompts || [])[Number(k)] || "";
  return "";
}

function camExtrasHtml(c) {
  const ex = c.extras || {};
  let h = '<details class="card cam-extras"><summary><b>🧮 Más fórmulas (opcionales, con tus números)</b></summary>' +
    '<div class="small muted">Solo se calculan si escribes los datos. La app no inventa conteos. Si marcas "usar", se promedian con la probabilidad del camino.</div>';
  for (const f of EXTRA_FORMULAS) {
    const inp = ex[f.key] || {};
    const r = computeExtra(f.key, inp);
    h += '<div class="cam-extra" data-extra="' + f.key + '"><b>' + esc(f.title) + '</b><div class="cam-formula">' + esc(f.formula) + '</div>';
    for (const [k, label] of f.fields) {
      h += '<label class="cam-label">' + esc(label) + '</label>';
      if (k === "lista") h += '<textarea class="text-input ens-input" rows="3" data-x="' + k + '">' + esc(inp[k] || "") + '</textarea>';
      else h += '<input class="text-input cam-xinput" inputmode="decimal" data-x="' + k + '" value="' + esc(inp[k] ?? "") + '" />';
    }
    const anyFilled = f.fields.some(([k]) => String(inp[k] ?? "").trim() !== "");
    if (anyFilled) h += r.ok ? r.lines.map((l) => '<div class="cam-formula">' + esc(l) + '</div>').join("") : '<div class="cam-why">' + esc(r.msg || "") + '</div>';
    if (f.key !== "bf" || true) h += '<label class="cam-use"><input type="checkbox" data-x="use" ' + (inp.use ? "checked" : "") + ' /> Usar este resultado en la combinación</label>';
    h += '</div>';
  }
  h += '<button class="btn btn-primary btn-full" data-action="camino-extras-calc" data-id="' + esc(c.id) + '">🧮 Calcular fórmulas</button>' +
    '<div class="cam-why">No se calculan ELBO ni Bayes jerárquico: necesitan un conjunto de datos que la app no tiene.</div>' +
    '<div class="cam-label-prob">' + esc(PROB_LABEL) + '</div></details>';
  return h;
}

function saveCaminoExtras(id) {
  const c = getCamino(state, id);
  if (!c) return;
  const extras = {};
  document.querySelectorAll(".cam-extra").forEach((box) => {
    const o = {};
    box.querySelectorAll("[data-x]").forEach((el) => { o[el.dataset.x] = el.type === "checkbox" ? el.checked : el.value; });
    extras[box.dataset.extra] = o;
  });
  c.extras = extras;
  persist();
  renderSheet();
  const d = document.querySelector(".cam-extras"); if (d) d.open = true;
  toast("🧮 Fórmulas calculadas.", "ok");
}

function saveCaminoFactors(id) {
  const c = getCamino(state, id);
  if (!c || caminoBusy) return;
  const fs = readCaminoFactorInputs("saved");
  if (!fs) return;
  if (!fs.length) { toast("Deja al menos un factor.", "bad"); return; }
  const old = c.factors || [];
  // Si cambió la chance de un factor, se aplica a ese factor en todos los pasos y variantes.
  const changed = [];
  fs.forEach((f, i) => { if (old[i] && Math.abs(clampChance(old[i].chance) - f.chance) > 1e-9) changed.push([i, f.chance]); });
  const apply = (arr) => { if (!Array.isArray(arr)) return arr; for (const [i, ch] of changed) if (i < arr.length) arr[i] = ch; return arr; };
  // Si se agregaron factores, se rellenan con su chance.
  const fixLen = (arr) => { const a = Array.isArray(arr) ? arr.slice(0, fs.length) : []; while (a.length < fs.length) a.push(clampChance(fs[a.length].chance)); return a; };
  c.factors = fs.map((f, i) => ({ ...f, source: old[i] && old[i].name === f.name ? old[i].source : "tuyo" }));
  for (const n of c.nodes || []) if (n.chances) n.chances = fixLen(apply(n.chances));
  for (const e of c.log || []) {
    if (e.chances) e.chances = fixLen(apply(e.chances));
    for (const v of e.variants || []) if (v.chances) v.chances = fixLen(apply(v.chances));
  }
  recalcCamino(c);
  persist();
  renderSheet();
  toast("🧮 Recalculado con tus números.", "ok");
}

/* ---------------- 🎭 El Ensayo (v4.5) ---------------- */
function openEnsayo(view = "new") {
  ensayoView = view;
  if (view === "new") ensayoCurrentId = null;
  if (loop.status === "running") {
    toast("La sala está platicando. Toca ⏸ Pausar o ⏹ Detener y luego abre 🎭 El Ensayo.");
  }
  openSheet("ensayo");
}

function captureEnsayoDrafts() {
  const p = $("#ensayo-plan");
  if (p) ensayoDraft = p.value;
  const rp = $("#ensayo-reply-text");
  if (rp) ensayoReplyDraft = rp.value;
}

function ensayoTurnHtml(t) {
  if (t.role === "user") {
    return `<div class="ens-turn user"><div class="ens-who">🙋 Tú</div><div class="ens-text">${esc(t.text)}</div></div>`;
  }
  return `<div class="ens-turn" style="--c:${esc(t.color || "#7c5cff")}"><div class="ens-who">${esc(t.emoji || "🎭")} ${esc(t.name || "Personaje")}</div><div class="ens-text">${esc(t.text)}</div></div>`;
}

function ensayoCardHtml(e, { open = false } = {}) {
  const done = e.status === "done";
  return `<div class="card ens-card">
    <div class="row between"><b class="ens-plan-title">🎭 ${esc(String(e.plan || "").slice(0, 70))}${String(e.plan || "").length > 70 ? "…" : ""}</b></div>
    <div class="small muted">${esc(fmtDate(e.createdAt))} · ${done ? "✅ terminado" : "⏳ a medias"}${e.method === "local" ? " · sin IA" : ""}</div>
    ${open ? "" : `<div class="row ens-actions"><button class="btn btn-sm btn-primary" data-action="ensayo-open" data-id="${esc(e.id)}">👀 Ver</button>
      <button class="btn btn-sm" data-action="ensayo-copy" data-id="${esc(e.id)}">📋 Copiar</button>
      <button class="btn btn-sm" data-action="ensayo-share" data-id="${esc(e.id)}">📤 Compartir</button>
      <button class="btn btn-sm btn-danger" data-action="ensayo-del" data-id="${esc(e.id)}">🗑️</button></div>`}
  </div>`;
}

function ensayoSheetHtml() {
  const list = ensureEnsayos(state).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const cur = ensayoCurrentId ? getEnsayo(state, ensayoCurrentId) : null;
  const keysOk = ensayoHasKeys();
  let body = "";

  const noKeysNote = keysOk ? "" : `<div class="ens-nokeys">🔑 No tienes llaves puestas, así que la IA no puede contestar. El ensayo se hará <b>sin IA</b>: respuestas de ejemplo marcadas "(sin IA)". Para que los personajes contesten de verdad, pon tus llaves gratis en 🏠 Menú general → ⚙️ Ajustes generales → 🔑 APIs.</div>`;

  if (!cur) {
    const examples = [
      "Hablar con mi familia de algo que no les va a gustar",
      "Presentar una canción nueva frente a otros",
      "Mandarle un mensaje a alguien para proponerle algo",
      "Defender mi idea en un desacuerdo"
    ];
    body += `<div class="card ens-hero">
      <h3 style="margin:0 0 6px">🎭 El Ensayo</h3>
      <p class="small muted" style="margin:0 0 8px">Escribe CUALQUIER cosa que vas a hacer o decir en la vida real: una plática con la familia, una canción, un juego, una idea de negocio, un mensaje, un plan, un desacuerdo… Tres personajes que le quedan a tu tema lo ensayan contigo. Al final te digo qué podría salir mal o qué te podrían rebatir, y una mejor forma de manejarlo.</p>
      ${noKeysNote}
      <textarea id="ensayo-plan" class="text-input ens-input" rows="4" maxlength="1500" placeholder="Ej. Voy a decirle a mi familia que… / Voy a enseñar mi rola nueva… / Le voy a mandar a…">${esc(ensayoDraft)}</textarea>
      <div class="ens-examples">${examples.map((x) => `<button class="chip" data-action="ensayo-example" data-text="${esc(x)}">${esc(x)}</button>`).join("")}</div>
      <button class="btn btn-primary btn-full" data-action="ensayo-start" ${ensayoBusy ? "disabled" : ""}>${ensayoBusy ? "⏳ Ensayando…" : "🎭 Empezar ensayo"}</button>
    </div>`;
    if (ensayoView === "library") {
      body = `<div class="row between section-head"><h3>📚 Ensayos guardados (${list.length})</h3><button class="btn btn-sm btn-primary" data-action="create-ensayo">➕ Nuevo</button></div>` +
        (list.length ? list.map((e) => ensayoCardHtml(e)).join("") : `<div class="card"><div class="small muted">Todavía no hay ensayos.</div></div>`);
    }
  } else {
    const e = cur;
    const done = e.status === "done";
    body += `<div class="card ens-hero">
      <div class="sheet-back-row"><button class="btn btn-sm" data-action="open-library" data-tab="ensayos">← Biblioteca</button><button class="btn btn-sm" data-action="ensayo-new">➕ Nuevo</button></div>
      <h3 style="margin:0">🎭 Ensayo</h3>
      <div class="ens-plan"><b>✍️ Lo que vas a hacer o decir:</b><div class="ens-text">${esc(e.plan)}</div></div>
      ${e.method === "local" ? `<div class="ens-nokeys">🔑 Este ensayo tiene partes <b>sin IA</b> (no había llaves o la IA no respondió). Las respuestas marcadas "(sin IA)" son ejemplos generales.</div>` : ""}
    </div>`;
    body += `<div class="card ens-stage">
      ${(e.turns || []).map(ensayoTurnHtml).join("") || `<div class="small muted">Los personajes van a contestar aquí.</div>`}
      ${ensayoBusy ? `<div class="ens-status">⏳ ${esc(ensayoStatus || "Ensayando…")}</div>` : ""}
    </div>`;
    if (!done) {
      body += `<div class="card">
        <b>🙋 ¿Qué les contestas? (opcional)</b>
        <textarea id="ensayo-reply-text" class="text-input ens-input" rows="3" maxlength="800" placeholder="Escribe cómo les responderías..." ${ensayoBusy ? "disabled" : ""}>${esc(ensayoReplyDraft)}</textarea>
        <button class="btn btn-full" data-action="ensayo-reply" ${ensayoBusy ? "disabled" : ""}>🙋 Contestar y seguir ensayo</button>
        <button class="btn btn-primary btn-full" data-action="ensayo-finish" ${ensayoBusy || !(e.turns || []).length ? "disabled" : ""}>🏁 Terminar y ver resultado</button>
      </div>`;
    } else {
      body += `<div class="card ens-result">
        <h3 style="margin:0 0 6px">⚠️ Qué podría salir mal o qué te podrían rebatir</h3>
        ${(e.objeciones || []).length ? `<ul class="ens-obj">${e.objeciones.map((o) => `<li>${esc(o)}</li>`).join("")}</ul>` : `<div class="small muted">Nada anotado.</div>`}
        <div class="row ens-actions"><button class="btn btn-sm" data-action="ensayo-copy" data-id="${esc(e.id)}" data-piece="obj">📋 Copiar</button></div>
      </div>
      <div class="card ens-result better">
        <h3 style="margin:0 0 6px">✨ Una mejor forma de manejarlo</h3>
        <div class="ens-text">${esc(e.mejorForma || "")}</div>
        <div class="row ens-actions">
          <button class="btn btn-sm btn-primary" data-action="ensayo-copy" data-id="${esc(e.id)}" data-piece="mejor">📋 Copiar</button>
          <button class="btn btn-sm" data-action="ensayo-share" data-id="${esc(e.id)}" data-piece="mejor">📤 Compartir</button>
        </div>
      </div>
      <div class="card"><div class="row ens-actions">
        <button class="btn btn-sm" data-action="ensayo-copy" data-id="${esc(e.id)}">📋 Copiar todo</button>
        <button class="btn btn-sm" data-action="ensayo-share" data-id="${esc(e.id)}">📤 Compartir todo</button>
        <button class="btn btn-sm btn-danger" data-action="ensayo-del" data-id="${esc(e.id)}">🗑️ Borrar</button>
      </div></div>`;
    }
  }
  return sheetShell("🎭 El Ensayo", null, body);
}

async function runEnsayoRound(e) {
  if (!Array.isArray(e.roles) || e.roles.length !== 3) {
    ensayoStatus = "🎭 Escogiendo personajes para tu tema…";
    if (sheetKind === "ensayo") renderSheet();
    const cast = await castRoles(e.plan);
    e.roles = cast.roles;
    if (cast.method === "local") e.method = "local";
    persist();
  }
  for (const role of e.roles) {
    ensayoStatus = `${role.emoji} ${role.name} está contestando…`;
    if (sheetKind === "ensayo") renderSheet();
    const res = await actorReply(e, role);
    if (res.method === "local") e.method = "local";
    e.turns.push({ role: "actor", key: role.key, name: role.name, emoji: role.emoji, color: role.color, text: res.text, at: Date.now() });
    persist();
    if (sheetKind === "ensayo") renderSheet();
  }
}

async function startEnsayo() {
  if (ensayoBusy) return;
  captureEnsayoDrafts();
  const plan = String(ensayoDraft || "").trim();
  if (plan.length < 5) { toast("Escribe qué vas a hacer o decir (mínimo unas palabras).", "bad"); return; }
  if (!ensayoHasKeys()) toast("🔑 Sin llaves: el ensayo será sin IA, con respuestas de ejemplo.");
  const e = newEnsayo(plan);
  ensureEnsayos(state).unshift(e);
  if (state.ensayos.length > 60) state.ensayos = state.ensayos.slice(0, 60);
  ensayoCurrentId = e.id;
  ensayoDraft = "";
  ensayoReplyDraft = "";
  ensayoBusy = true;
  persist();
  renderSheet();
  try {
    await runEnsayoRound(e);
  } finally {
    ensayoBusy = false;
    ensayoStatus = "";
    persist();
    if (sheetKind === "ensayo") renderSheet();
  }
}

async function replyEnsayo() {
  if (ensayoBusy) return;
  const e = ensayoCurrentId ? getEnsayo(state, ensayoCurrentId) : null;
  if (!e || e.status === "done") return;
  captureEnsayoDrafts();
  const txt = String(ensayoReplyDraft || "").trim();
  if (!txt) { toast("Escribe tu respuesta o toca 🏁 Terminar.", "bad"); return; }
  e.turns.push({ role: "user", text: txt, at: Date.now() });
  ensayoReplyDraft = "";
  ensayoBusy = true;
  persist();
  renderSheet();
  try {
    await runEnsayoRound(e);
  } finally {
    ensayoBusy = false;
    ensayoStatus = "";
    persist();
    if (sheetKind === "ensayo") renderSheet();
  }
}

async function finishEnsayo() {
  if (ensayoBusy) return;
  const e = ensayoCurrentId ? getEnsayo(state, ensayoCurrentId) : null;
  if (!e) return;
  ensayoBusy = true;
  ensayoStatus = "🏁 Sacando objeciones y una mejor forma…";
  renderSheet();
  try {
    const res = await closeEnsayo(e);
    e.objeciones = res.objeciones || [];
    e.mejorForma = res.mejorForma || "";
    if (res.method === "local") e.method = "local";
    e.status = "done";
    e.finishedAt = Date.now();
    persist();
    toast("🎭 Ensayo guardado.", "ok");
  } finally {
    ensayoBusy = false;
    ensayoStatus = "";
    if (sheetKind === "ensayo") renderSheet();
  }
}

/* ---------------- Encabezado ---------------- */
function updateHeader() {
  const r = room();
  const title = $("#room-title");
  if (title) title.textContent = `${r.emoji || "💬"} ${r.name}`;
  const inp = $("#topic-input");
  if (inp && document.activeElement !== inp) inp.value = r.topic || "";
  updatePizarraBadge();
}

function updatePizarraBadge() {
  const n = pizarraCount(room());
  const b = $("#pizarra-badge");
  b.textContent = String(n);
  b.classList.toggle("hidden", n === 0);
}

function renderAgentBar() {
  const r = room();
  $("#agent-bar").innerHTML = r.agents
    .map((a) => {
      const speaking = loop.thinking && loop.thinking.id === a.id;
      const next = loop.forcedNext === a.id;
      return `<button class="agent-chip ${a.muted ? "muted" : ""} ${speaking ? "speaking" : ""} ${next ? "next" : ""}" style="--c:${esc(a.color)}" data-action="give-word" data-id="${a.id}" title="Darle la palabra a ${esc(a.name)}">${avatarHtml(a, "av-chip")} ${esc(a.name)}${next ? " 👆" : ""}</button>`;
    })
    .join("") +
    `<span class="live-mini"><span class="dot-live" id="status-dot"></span><span id="status-text">Listo</span><span id="status-turns"></span></span>`;
}

/* ---------------- Mensajes ---------------- */
function agentTitle(r, agentId) {
  const a = r.agents.find((x) => x.id === agentId);
  return a && a.title ? a.title : "";
}

function toolsHtml(m) {
  if (!Array.isArray(m.tools) || !m.tools.length) return "";
  return `<div class="tool-chips">` + m.tools.map((t) => {
    if (t.type === "buscar") {
      const src = (t.sources || []).filter((s) => /^https?:/.test(s)).slice(0, 3)
        .map((s) => `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s.replace(/^https?:\/\//, "").slice(0, 60))}</a>`).join("<br>");
      const links = (t.links && t.links.length ? t.links : defaultSearchLinks(t.query)).filter((l) => /^https:\/\//.test(l.url || ""));
      const linkHtml = `<div class="search-links">${links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join("")}</div>`;
      return `<details class="tool-chip"><summary>${esc(t.label)}</summary><div class="tool-detail">${esc(t.detail || "")}${src ? `<div class="tool-sources">${src}</div>` : ""}</div></details>${linkHtml}`;
    }
    if (t.type === "nota") {
      return `<details class="tool-chip"><summary>${esc(t.label)}</summary><div class="tool-detail">${esc(t.detail || "")}</div></details>`;
    }
    return `<span class="tool-chip ${t.bad ? "bad" : ""}">${esc(t.label)}</span>`;
  }).join("") + `</div>`;
}

function deliverableBodyHtml(d) {
  const content = d.content || "";
  const isHtml = d.format === "html" || /<html[\s>]|<!doctype/i.test(content);
  if (!isHtml) {
    const md = renderMarkdownSafe(content);
    if (md) return '<div class="deliv-md">' + md + '</div>';
  }
  return '<pre class="deliv-pre">' + esc(content) + '</pre>';
}

function deliverableCardHtml(d) {
  return `<div class="deliv-card" style="--c:${esc(d.color || "#c084fc")}">
    <div class="deliv-head"><span>📦 <b>${esc(d.title)}</b></span><span class="small muted">${esc(d.emoji || "")} ${esc(d.by || "")} · .${d.format === "html" ? "html" : "md"}</span></div>
    <details class="deliv-body"><summary>Ver contenido</summary>${deliverableBodyHtml(d)}</details>
    <div class="row deliv-actions">
      <button class="btn btn-sm" data-action="copy-deliv" data-id="${esc(d.id)}">📋 Copiar</button>
      <button class="btn btn-sm" data-action="dl-deliv" data-id="${esc(d.id)}" data-fmt="md">⬇ .md</button>
      <button class="btn btn-sm" data-action="dl-deliv" data-id="${esc(d.id)}" data-fmt="html">⬇ .html</button>
    </div></div>`;
}

function deliverablesHtml(r, m) {
  if (!Array.isArray(m.deliverables) || !m.deliverables.length) return "";
  return m.deliverables.map((id) => (r.deliverables || []).find((d) => d.id === id)).filter(Boolean).map(deliverableCardHtml).join("");
}

function contributionsHtml(m) {
  if (!m.hybrid || !Array.isArray(m.contributions) || !m.contributions.length) return "";
  return `<details class="tool-chip aportes"><summary>🧠 Ver aportes (${m.contributions.length} mentes)</summary><div class="tool-detail">${m.contributions.map((c) => `<div class="aporte" style="--c:${esc(c.color || "#c084fc")}"><b>${esc(c.emoji || "")} ${esc(c.name)}:</b> ${esc(c.text)}</div>`).join("")}</div></details>`;
}

function messageHtml(r, m) {
  if (m.role === "system" && m.seedBanner) {
    const sb = m.seedBanner;
    return `<div class="msg seed-banner">
      <div class="seed-banner-head"><b>🌱 Semilla v${esc(sb.version || 1)} plantada</b><span>Continúa desde el desacuerdo, sin repetir</span></div>
      ${sb.resumen ? `<div class="seed-line"><b>📍 Dónde se quedó:</b> ${esc(sb.resumen)}</div>` : ""}
      ${sb.desacuerdo ? `<div class="seed-line"><b>⚡ Desacuerdo abierto:</b> ${esc(sb.desacuerdo)}</div>` : ""}
      ${sb.preguntaClave ? `<div class="seed-line"><b>❓ Pregunta clave:</b> ${esc(sb.preguntaClave)}</div>` : ""}
    </div>`;
  }
  if (m.role === "system") return `<div class="msg system">${esc(m.text)}</div>`;
  if (m.role === "user") {
    const img = m.image
      ? `<img class="msg-img" src="${esc(m.image)}" alt="Imagen de Alfredo" data-action="view-image" loading="lazy" />`
      : m.imageDropped ? `<div class="img-dropped">📷 (imagen liberada para ahorrar espacio)</div>` : "";
    return `<div class="msg user" data-mid="${esc(m.id || "")}">
      <div class="msg-head"><span class="msg-avatar">🙋</span><span class="msg-name">Alfredo</span></div>
      ${img}${m.text ? `<div class="msg-text">${esc(m.text)}</div>` : ""}</div>`;
  }
  const title = m.hybrid ? "Varias mentes, una sola voz" : agentTitle(r, m.agentId);
  return `<div class="msg" data-mid="${esc(m.id || "")}" style="--c:${esc(m.color || "#7c5cff")}">
    <div class="msg-head"><span class="msg-avatar">${msgAvatarHtml(r, m)}</span><span class="msg-name">${esc(m.name)}</span>${title ? `<span class="msg-title">${esc(title)}</span>` : ""}${m.badge ? `<span class="msg-badge">${esc(m.badge)}</span>` : ""}</div>
    ${m.text ? `<div class="msg-text">${esc(m.text)}</div>` : ""}${galleryHtml(m)}${deliverablesHtml(r, m)}${toolsHtml(m)}${contributionsHtml(m)}</div>`;
}

function typingHtml() {
  if (!loop.thinking) return "";
  const a = loop.thinking;
  return `<div class="msg typing" id="typing" style="--c:${esc(a.color)}">
    <div class="msg-head"><span class="msg-avatar">${avatarHtml(a, "av-msg")}</span><span class="msg-name">✍️ ${esc(a.name)} pensando<span class="typing-dots"><span>.</span><span>.</span><span>.</span></span></span></div></div>`;
}

function emptyHtml() {
  const keys = countConfiguredKeys();
  const r = room();
  const match = !r.plantedSeed && r.topic && r.topic.trim().length >= 3 ? findMatchingSeed(state, r.topic) : null;
  lastEmptySuggestId = match ? match.id : null;
  const suggestHtml = match
    ? `<div class="seed-suggest"><div><b>🌱 Tienes una semilla de este tema (v${esc(match.version || 1)})</b><div class="small muted">${esc(match.topic)}</div></div><button class="btn btn-sm btn-primary" data-action="plant-here" data-id="${esc(match.id)}">🌱 Plantar aquí</button></div>`
    : "";
  return `<div class="empty">${suggestHtml}<span class="big" aria-hidden="true">💬</span><b>Escribe un tema arriba</b> y toca <b>▶ Iniciar</b>.<br>Los agentes platican hasta que tú toques <b>⏹</b>.<br>Con 📷 les mandas una foto y todos la ven.
    <div class="empty-actions"><button class="btn btn-primary" data-action="open-create">＋ Nueva plática</button>${keys.total === 0 ? `<button class="btn" data-action="open-general" data-tab="apis">🔑 Pega tus llaves gratis</button>` : ""}</div>
    <div class="starter-chips">${STARTER_TOPICS.slice(0, 6).map((t) => `<button data-action="pick-topic" data-topic="${esc(t)}">${esc(t)}</button>`).join("")}</div></div>`;
}

function messagesHtml(r) {
  if (!r.messages.length && !loop.thinking) return emptyHtml();
  return r.messages.map((m) => messageHtml(r, m)).join("") + typingHtml();
}

function rerenderMessages() {
  $("#messages").innerHTML = messagesHtml(room());
  renderAgentBar();
  if (stickToBottom) scrollToBottom();
}

function appendMessage(m) {
  const box = $("#messages");
  const empty = box.querySelector(".empty");
  if (empty) empty.remove();
  const typing = $("#typing");
  const tmp = document.createElement("div");
  tmp.innerHTML = messageHtml(room(), m);
  const node = tmp.firstElementChild;
  if (typing) box.insertBefore(node, typing);
  else box.appendChild(node);
  updatePizarraBadge();
  if (stickToBottom) scrollToBottom();
  else {
    unseenNew++;
    const b = $("#new-msgs");
    b.textContent = `↓ ${unseenNew} nuevo${unseenNew > 1 ? "s" : ""}`;
    b.classList.remove("hidden");
  }
}

function updateTyping() {
  const box = $("#messages");
  const old = $("#typing");
  if (old) old.remove();
  if (loop.thinking) {
    const empty = box.querySelector(".empty");
    if (empty) empty.remove();
    box.insertAdjacentHTML("beforeend", typingHtml());
  } else if (!room().messages.length) {
    box.innerHTML = messagesHtml(room());
  }
  renderAgentBar();
  if (stickToBottom) scrollToBottom();
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    if (document.documentElement.scrollHeight <= window.innerHeight + 2) { window.scrollTo({ top: 0 }); return; }
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
    unseenNew = 0;
    $("#new-msgs").classList.add("hidden");
  });
}

function nearBottom() {
  const doc = document.documentElement;
  return window.innerHeight + window.scrollY >= doc.scrollHeight - 140;
}

window.addEventListener("scroll", () => {
  if (nearBottom()) {
    stickToBottom = true;
    unseenNew = 0;
    $("#new-msgs").classList.add("hidden");
  } else {
    stickToBottom = false;
  }
}, { passive: true });

/* ---------------- Dock ---------------- */
function updateControls() {
  const primary = $("#btn-primary");
  const stop = $("#btn-stop");
  const step = $("#btn-step");
  if (!primary || !stop || !step) return;
  const running = loop.status === "running";
  const paused = loop.status === "paused";
  primary.dataset.action = running ? "pause-resume" : "start";
  primary.textContent = running ? "⏸ Pausar" : paused ? "▶ Seguir" : "▶ Iniciar";
  primary.setAttribute("aria-label", running ? "Pausar la plática" : paused ? "Seguir la plática" : "Iniciar la plática");
  primary.classList.toggle("is-pause", running);
  stop.disabled = loop.status === "idle" && !loop.busy;
  step.disabled = running || loop.busy;
}

function updateStatus() {
  const dot = $("#status-dot");
  const txt = $("#status-text");
  const r = room();
  dot.className = "dot-live" + (loop.status === "running" ? " run" : loop.status === "paused" ? " pause" : "");
  let t = loop.statusText;
  if (!t) {
    if (loop.thinking) t = `✍️ ${loop.thinking.name} pensando…`;
    else if (loop.status === "running") t = "En vivo";
    else if (loop.status === "paused") t = "En pausa";
    else t = r.messages.length ? "Detenido" : "Listo para empezar";
  }
  txt.textContent = t;
  $("#status-turns").textContent = r.turns ? `Turnos: ${r.turns}` : "";
}

function initDock() {
  const dock = $("#dock");
  const syncDock = () => {
    document.documentElement.style.setProperty("--dock-h", dock.offsetHeight + "px");
  };
  if (window.ResizeObserver) new ResizeObserver(syncDock).observe(dock);
  window.addEventListener("resize", syncDock);
  syncDock();
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const onVV = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--dock-bottom", kb > 80 ? kb + "px" : "0px");
      document.body.classList.toggle("kb-open", kb > 80);
      syncDock();
      if (kb > 80 && stickToBottom) scrollToBottom();
    };
    vv.addEventListener("resize", onVV);
    vv.addEventListener("scroll", onVV);
  }
  const ta = $("#intervene-text");
  ta.addEventListener("input", () => {
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
  });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      doIntervene();
    }
  });
  const topic = $("#topic-input");
  topic.addEventListener("input", () => {
    const r = room();
    r.topic = topic.value;
    if (!r.messages.length && !loop.thinking && !r.plantedSeed) {
      const m = r.topic.trim().length >= 3 ? findMatchingSeed(state, r.topic) : null;
      const mid = m ? m.id : null;
      if (mid !== lastEmptySuggestId) $("#messages").innerHTML = messagesHtml(r);
    }
  });
  topic.addEventListener("change", () => { room().topic = topic.value.trim(); persist(); });
  topic.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      topic.blur();
      if (loop.status === "idle") startLoop();
    }
  });
  $("#image-input").addEventListener("change", onImagePicked);
}

/* ---------------- Imágenes ---------------- */
async function compressImage(file, maxDim = 1024, quality = 0.78) {
  // v4.3: primero Compressor.js (corrige orientación de fotos del cel); si falla, el canvas de siempre
  try {
    const out = await compressWithLib(file, maxDim, quality);
    if (typeof out === "string" && out.startsWith("data:image/")) return out;
  } catch {}
  return compressImageCanvas(file, maxDim, quality);
}

async function compressImageCanvas(file, maxDim = 1024, quality = 0.78) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bmp = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
  const w0 = bmp.width || bmp.naturalWidth;
  const h0 = bmp.height || bmp.naturalHeight;
  const scale = Math.min(1, maxDim / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", quality);
}

async function onImagePicked(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (!/^image\//.test(file.type)) {
    toast("Ese archivo no es una imagen.", "bad");
    return;
  }
  try {
    toast("📷 Preparando imagen…");
    pendingImage = await compressImage(file);
    renderAttachPreview();
  } catch (err) {
    toast("No pude leer esa imagen.", "bad");
  }
}

function renderAttachPreview() {
  const box = $("#attach-preview");
  $(".cbtn-img").classList.toggle("has", !!pendingImage);
  if (!pendingImage) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.innerHTML = `<div class="attach-chip"><img src="${pendingImage}" alt="Vista previa" /><span>Imagen lista</span><button data-action="remove-image" title="Quitar imagen">✕</button></div>`;
  box.classList.remove("hidden");
}

/* ---------------- CICLO CONTINUO ---------------- */
function readTopicFromInput() {
  const inp = $("#topic-input");
  if (inp) {
    room().topic = inp.value.trim();
    persist();
  }
}

function setStatusText(t) {
  loop.statusText = t;
  updateStatus();
}

function clearTimer() {
  if (loop.timer) {
    clearTimeout(loop.timer);
    loop.timer = null;
  }
}

function sleep(ms, runId) {
  return new Promise((resolve) => {
    loop.timer = setTimeout(() => {
      loop.timer = null;
      resolve(runId === loop.runId);
    }, ms);
  });
}

function ensureReady() {
  readTopicFromInput();
  const r = room();
  if (!r.topic && r.mode === "autonomous" && (r.tasks || []).length) {
    r.topic = "Mis tareas";
    $("#topic-input").value = r.topic;
    persist();
  }
  if (!r.topic) {
    const hasImage = r.messages.some((m) => m.image);
    if (hasImage) {
      r.topic = "La imagen que mandó Alfredo";
      $("#topic-input").value = r.topic;
      persist();
    } else {
      toast("✍️ Primero escribe un tema arriba.", "bad");
      $("#topic-input").focus();
      return false;
    }
  }
  if (activeAgents(r).length < 1) {
    toast("Necesitas al menos 1 agente activo.", "bad");
    return false;
  }
  if (countConfiguredKeys().total === 0) {
    toast("🔑 Todavía no tienes llaves. Pégalas en Ajustes generales → APIs.", "bad");
    openSheet("general", "apis");
    return false;
  }
  return true;
}

function startLoop() {
  if (!ensureReady()) return;
  const r = room();
  if (loop.status === "running") return;
  const wasPaused = loop.status === "paused";
  const wasBusy = loop.busy;
  if (r.mode === "autonomous" && (r.tasks || []).length && !pendingTasks(r).length) {
    toast("✅ Todas tus tareas están listas. Agrega otra en 📝 Pizarra.");
    return;
  }
  loop.status = "running";
  loop.statusText = "";
  if (!wasPaused) {
    const pend0 = pendingTasks(r);
    const startText = r.mode === "autonomous"
      ? (pend0.length ? `🤖 El equipo empezó a trabajar en tus ${pend0.length} tarea${pend0.length > 1 ? "s" : ""} pendiente${pend0.length > 1 ? "s" : ""}` : `🤖 El equipo empezó a trabajar sobre: “${r.topic}”`)
      : r.mode === "hybrid"
        ? `🧬 La Mente Híbrida empezó sobre: “${r.topic}”`
        : `▶ Inició la plática sobre: “${r.topic}”`;
    r.messages.push({ id: uid("m"), role: "system", text: startText, at: Date.now() });
    persist();
    appendMessage(r.messages[r.messages.length - 1]);
  }
  if (!wasBusy) loop.runId++;
  updateControls();
  updateStatus();
  if (!loop.busy) tick(loop.runId);
}

function pauseLoop() {
  if (loop.status !== "running") return;
  loop.status = "paused";
  clearTimer();
  loop.statusText = loop.busy ? "En pausa (termina el turno actual)" : "En pausa";
  updateControls();
  updateStatus();
}

function resumeLoop() {
  if (loop.status !== "paused") return;
  startLoop();
}

async function runSeedExtraction(targetRoom, { force = false, silent = false } = {}) {
  if (seedBusy) return null;
  if (realMessagesOf(targetRoom).length < 2) {
    if (!silent) toast("Hace falta al menos 2 mensajes reales para crear una semilla.", "bad");
    return null;
  }
  seedBusy = true;
  if (sheetKind === "pizarra" || sheetKind === "library") renderSheet();
  try {
    const res = await createSeedFromRoom(state, targetRoom, { force });
    if (res && res.ok && res.seed) {
      persist();
      if (!res.reused) {
        toast(`🌱 Semilla v${res.seed.version} guardada en Biblioteca → Semillas`, "ok");
      } else if (!silent) {
        toast(`🌱 Ya tenías la Semilla v${res.seed.version} de estos mensajes.`);
      }
      return res.seed;
    }
    if (!silent && res && res.reason) toast(res.reason, "bad");
    return null;
  } catch {
    if (!silent) toast("No se pudo crear la semilla.", "bad");
    return null;
  } finally {
    seedBusy = false;
    if (sheetKind === "pizarra" || sheetKind === "library") renderSheet();
  }
}

function plantSeed(seed, inCurrentRoom = false) {
  if (!seed) return;
  const payload = makePlantedPayload(seed);
  const bannerMsg = {
    id: uid("m"),
    role: "system",
    text: `🌱 Semilla v${seed.version || 1} plantada: ${seed.topic || ""}`,
    seedBanner: payload,
    at: Date.now()
  };
  if (inCurrentRoom) {
    const r = room();
    if (!r.topic || !r.topic.trim()) r.topic = seed.topic || "";
    r.plantedSeed = payload;
    r.messages.push(bannerMsg);
    r.updatedAt = Date.now();
  } else {
    const cur = room();
    const nr = createRoomFromPreset(cur.presetId || "blanco", `${cur.name}`);
    nr.topic = seed.topic || "";
    nr.mode = cur.mode || nr.mode;
    nr.length = cur.length || nr.length;
    nr.delay = cur.delay || nr.delay;
    nr.plantedSeed = payload;
    nr.messages.push(bannerMsg);
    state.rooms.unshift(nr);
    switchRoom(nr.id);
  }
  persist();
  closeSheet();
  refreshAll();
  toast(`🌱 Semilla v${seed.version || 1} plantada. Toca ▶ Iniciar para seguir desde el desacuerdo.`, "ok");
}

function stopLoop(reason = "⏹ Detenido por ti", { autoSeed = true } = {}) {
  const wasActive = loop.status !== "idle" || loop.busy;
  const stoppedRoom = room();
  loop.status = "idle";
  loop.runId++;
  clearTimer();
  if (loop.abort) {
    loop.abort.abort();
    loop.abort = null;
  }
  loop.thinking = null;
  loop.statusText = "";
  if (wasActive && reason) {
    stoppedRoom.messages.push({ id: uid("m"), role: "system", text: reason, at: Date.now() });
    persist();
  }
  updateTyping();
  rerenderMessages();
  updateControls();
  updateStatus();
  if (wasActive && autoSeed && realMessagesOf(stoppedRoom).length >= 2) {
    runSeedExtraction(stoppedRoom, { force: false, silent: true });
  }
}

async function stepOnce() {
  if (!ensureReady()) return;
  if (loop.busy) {
    toast("Espera a que termine el turno actual.");
    return;
  }
  if (loop.status === "running") {
    toast("Está corriendo; usa ⏸ Pausar para ir turno por turno.");
    return;
  }
  loop.runId++;
  await tick(loop.runId, true);
}

async function tick(runId, single = false) {
  if (loop.busy) return;
  if (runId !== loop.runId) return;
  if (!single && loop.status !== "running") return;
  const r = room();

  const hybrid = r.mode === "hybrid";
  const decision = planTurn(r, loop.forcedNext);
  const speaker = hybrid ? HYBRID_SPEAKER : (decision.speaker || pickNextSpeaker(r, loop.forcedNext));
  if (!speaker) {
    toast("No hay agentes activos en la sala.", "bad");
    stopLoop("⏹ Sin agentes activos");
    return;
  }
  loop.forcedNext = null;
  loop.busy = true;
  loop.thinking = speaker;
  loop.statusText = "";
  loop.abort = new AbortController();
  updateTyping();
  updateStatus();

  let waitMs = (Number(r.delay) || 3) * 1000;
  let ok = false;
  try {
    const onSt = (t) => {
      if (runId === loop.runId) setStatusText(t);
    };
    const msg = hybrid ? await runHybridTurn(r, loop.abort.signal, onSt) : await runAgentTurn(r, speaker, loop.abort.signal, onSt, decision);
    if (runId !== loop.runId) return;
    r.messages.push(msg);
    r.turns += 1;
    r.updatedAt = Date.now();
    trimRoom(r);
    persist();
    loop.errorStreak = 0;
    ok = true;
    loop.thinking = null;
    loop.statusText = "";
    updateTyping();
    appendMessage(msg);
    if (sheetKind === "pizarra" || sheetKind === "evo") renderSheet();
  } catch (err) {
    if (runId !== loop.runId || err?.name === "AbortError" || /Cancelado/.test(err?.message || "")) return;
    loop.thinking = null;
    loop.statusText = "";
    updateTyping();
    if (err?.noKeys) {
      toast(err.message, "bad");
      stopLoop("⏹ Faltan llaves de API");
      return;
    }
    loop.errorStreak++;
    try { noteTurnError(r, speaker.name, err.message); } catch {}
    const wait = Math.min(60, Math.round((err?.retryInMs || 15000) / 1000));
    const note = { id: uid("m"), role: "system", text: `⚠️ ${speaker.name} no pudo responder: ${String(err.message).slice(0, 180)}. Reintento en ${wait}s…`, at: Date.now() };
    r.messages.push(note);
    persist();
    appendMessage(note);
    waitMs = wait * 1000;
    if (loop.errorStreak >= 6 && loop.status === "running") {
      stopLoop("⏹ Se detuvo sola: las llaves llevan varios intentos fallando. Revisa ⚙️ → Llaves.");
      toast("Las APIs siguen fallando. Revisa tus llaves.", "bad");
      return;
    }
  } finally {
    loop.busy = false;
    loop.abort = null;
    updateControls();
    updateStatus();
  }

  if (runId !== loop.runId) return;
  if (single) {
    updateStatus();
    return;
  }
  if (loop.status !== "running") {
    updateStatus();
    return;
  }
  if (ok && r.mode === "autonomous" && (r.tasks || []).length && !pendingTasks(r).length) {
    loop.status = "paused";
    loop.statusText = "✅ Todas tus tareas están listas";
    const note = { id: uid("m"), role: "system", text: "✅ Todas tus tareas están listas", at: Date.now() };
    r.messages.push(note);
    persist();
    appendMessage(note);
    toast("✅ Todas tus tareas están listas", "ok");
    updateControls();
    updateStatus();
    if (sheetKind === "pizarra") renderSheet();
    return;
  }
  if (ok) setStatusText(`En vivo · siguiente en ${Math.round(waitMs / 1000)}s`);
  const still = await sleep(waitMs, runId);
  if (!still || loop.status !== "running") return;
  loop.statusText = "";
  tick(runId);
}

function taskAddedNote(r, added) {
  const note = { id: uid("m"), role: "system", text: `✅ ${added.length > 1 ? added.length + " tareas agregadas" : "Tarea agregada"}: ${added.map((t) => "#" + t.n + " " + t.text).join(" · ")}`, at: Date.now() };
  r.messages.push(note);
  appendMessage(note);
  updatePizarraBadge();
}

function doIntervene() {
  const ta = $("#intervene-text");
  const text = ta.value.trim();
  if (!text && !pendingImage) return;
  const r = room();
  const slash = /^[/](?:tarea|task)s?\b[:\s]*([\s\S]*)$/i.exec(text);
  const directOrder = r.mode === "autonomous" && text && !pendingImage && !slash && !(r.tasks || []).some((t) => t.status !== "done") && loop.status !== "running";
  if (slash || directOrder) {
    const body = slash ? slash[1].trim() : text;
    if (!body) { toast("✍️ Escribe la tarea después de /tarea"); return; }
    const added = addTasksFromText(r, body, "Alfredo");
    ta.value = "";
    ta.style.height = "auto";
    persist();
    taskAddedNote(r, added);
    if (r.mode !== "autonomous") toast("🤖 Tareas guardadas. Activa 🤖 Autónomo en ⚙️ → Sala para que las trabajen.");
    else if (loop.status === "running" && !loop.busy) { clearTimer(); loop.runId++; tick(loop.runId); }
    else toast("🤖 Tarea guardada. Toca ▶ Iniciar para que el equipo la trabaje.");
    return;
  }
  if (r.mode === "adult21" && isStopWord(text)) {
    ta.value = "";
    ta.style.height = "auto";
    r.toneCool = true;
    stopLoop("🛑 Alfredo dijo «para»: se detuvo y se bajó el tono.");
    persist();
    toast("🛑 Detenido. Se bajó el tono.", "ok");
    return;
  }
  if (r.toneCool && text) r.toneCool = false;
  const msg = { id: uid("m"), role: "user", name: "Alfredo", text, at: Date.now() };
  if (pendingImage) msg.image = pendingImage;
  r.messages.push(msg);
  r.updatedAt = Date.now();
  try { recordUserIntervention(r, text, !!msg.image); } catch {}
  persist();
  pendingImage = null;
  renderAttachPreview();
  ta.value = "";
  ta.style.height = "auto";
  stickToBottom = true;
  appendMessage(msg);
  scrollToBottom();
  if (loop.status === "running" && !loop.busy) {
    clearTimer();
    loop.runId++;
    tick(loop.runId);
  } else if (loop.status === "idle" && !loop.busy) {
    toast(msg.image ? "📷 Imagen enviada. Toca ▶ Iniciar para que la comenten." : "🎤 Listo. Toca ▶ Iniciar para que te contesten.");
  }
}

function clearConversation() {
  const r = room();
  if (!r.messages.length && !(r.board || []).length && !(r.deliverables || []).length) return;
  if (!confirm("¿Limpiar la conversación y la pizarra de esta sala? Los agentes se quedan igual.")) return;
  stopLoop("");
  r.messages = [];
  r.turns = 0;
  r.summary = "";
  r.summaryUpto = 0;
  r.board = [];
  r.votes = [];
  r.deliverables = [];
  persist();
  rerenderMessages();
  updateStatus();
  updatePizarraBadge();
  if (sheetKind) renderSheet();
  toast("🧹 Conversación limpia.", "ok");
}


/* ---------------- 🧬 Panel Evolution X ---------------- */
function evoChipHtml() {
  const c = getEvolution().current;
  const txt = c ? levelLabel(c.level) : "⚡ Evolution X";
  return `<button class="evo-chip" data-action="open-evo" title="Evolution X">${esc(txt)}</button>`;
}
function evoEmpty(t) { return `<div class="evo-muted">${t || "Sin datos todavía: se llena solo con turnos reales."}</div>`; }
function evoList(arr, fn, empty) { return arr && arr.length ? arr.map(fn).join("") : evoEmpty(empty); }
function evoTime(ts) { return `<span class="evo-muted">${esc(fmtDate(ts))}</span>`; }

function evoSheetHtml() {
  const tabs = [["estado", "Estado"], ["memoria", "Memoria"], ["exper", "Experimentos"], ["rend", "Rendimiento"]];
  if (!tabs.some(([k]) => k === sheetTab)) sheetTab = "estado";
  let body = "";
  if (sheetTab === "estado") body = evoEstadoHtml();
  if (sheetTab === "memoria") body = evoMemoriaHtml();
  if (sheetTab === "exper") body = evoExperHtml();
  if (sheetTab === "rend") body = evoRendHtml();
  return sheetShell("🧬 Evolution X", tabs, body);
}

function evoEstadoHtml() {
  const r = room();
  const ev = getEvolution();
  const c = ev.current;
  const o = getOps(r.id);
  const ov = omegaView(r);
  const ver = ev.versions.length ? "v" + ev.versions[ev.versions.length - 1].n : "v0 (inicial)";
  const opsBlock = (title, arr) => `<div class="evo-item"><b>${title}</b> (${arr.length})${arr.length ? arr.slice(-4).reverse().map((x) => `<div class="evo-muted">• ${esc(x.text)}</div>`).join("") : ""}</div>`;
  return `
  <section class="evo-sec"><h3>🧠 Estado cognitivo</h3>
    ${c ? `<div class="evo-kv"><span>Nivel activo</span><b>${esc(levelLabel(c.level))}</b></div>
    <div class="evo-item"><b>${esc((LEVELS[c.level] || {}).full || "")}</b><div class="evo-muted">Por qué: ${esc(c.reason)}</div>${evoTime(c.at)}</div>` : evoEmpty("Todavía no corre ningún turno.")}
    <div class="evo-kv"><span>Versión de arquitectura</span><b>${esc(ver)}</b></div>
    <div class="evo-kv"><span>Turnos registrados</span><b>${ev.traces.length}</b></div>
    <div class="evo-kv"><span>Evoluciones aplicadas</span><b>${(ev.applied || []).length}</b></div>
  </section>
  <section class="evo-sec"><h3>🎛️ Conciencia operativa</h3>
    ${opsBlock("✅ Conocido", o.known)}${opsBlock("❓ Desconocido", o.unknown)}${opsBlock("🔎 Verificado", o.verified)}${opsBlock("⚔️ Contradicciones", o.contradictions)}${opsBlock("🆘 Necesita ayuda", o.needsHelp)}
    <div class="evo-kv"><span>¿Frenar por falta de evidencia?</span><b>${o.shouldStopForLackOfEvidence ? "Sí" : "No"}</b></div>
  </section>
  <section class="evo-sec"><h3>🧑‍🤝‍🧑 Agentes activos · Agent Evolution</h3>
    ${evoList(ov.agentEvo, (a) => `<div class="evo-item">${avatarHtml(room().agents.find((x) => x.id === a.id) || a, "av-list")} <b>${esc(a.name)}</b>${a.muted ? " 🔇" : ""} · ${a.turns} turnos · calidad ${a.avg ?? "—"} · cooperación ${a.coop}</div>`)}
    ${ov.lineups.length ? `<div class="evo-item"><b>Neural Architect</b> recomienda (N${ov.lineups[0].level}): ${ov.lineups[0].lineup.map((x) => esc(x.name)).join(", ")}</div>` : ""}
  </section>
  <section class="evo-sec"><h3>🌀 Procesos de razonamiento recientes</h3>
    ${evoList(ev.traces.filter((t) => t.roomId === r.id).slice(-8).reverse(), (t) => `<div class="evo-item"><b>${esc(t.agent)}</b> · ${esc(levelLabel(t.level))} · puntaje ${t.criticScore ?? t.score}${t.model ? " · " + esc(t.model) : ""}${t.keyLabel ? " · " + esc(t.keyLabel) : ""}
      <div class="evo-muted">${esc(t.reason || "")}${t.agentReason ? " · Agente: " + esc(t.agentReason) : ""}${t.supporters && t.supporters.length ? " · 🤝 " + esc(t.supporters.join(", ")) : ""}${t.extraCalls ? " · " + t.extraCalls + " llamada(s) extra" : ""}</div>${evoTime(t.at)}</div>`)}
  </section>
  <section class="evo-sec"><h3>⚙️ Sistemas Ω activos en el último turno</h3>
    ${ov.systems.length ? ov.systems[0].systems.map((n) => `<span class="evo-tag">${esc(n)}</span>`).join("") : evoEmpty()}
    ${ov.stagnant ? `<div class="evo-item">✨ Creative Mutation activa: se detectó estancamiento.</div>` : ""}
  </section>`;
}

function evoMemoriaHtml() {
  const ev = getEvolution();
  const mem = (k, title) => `<section class="evo-sec"><h3>${title} (${ev.memories.filter((m) => m.kind === k).length})</h3>${evoList(ev.memories.filter((m) => m.kind === k).slice(-12).reverse(), (m) => `<div class="evo-item">${esc(m.text)}<div>${evoTime(m.at)}</div></div>`)}</section>`;
  return mem("e", "🕰️ Memoria episódica") + mem("s", "📚 Memoria semántica") + mem("p", "🧭 Memoria procedimental") + `
  <section class="evo-sec"><h3>🧬 ADN cognitivo (${ev.dna.length})</h3>${evoList(ev.dna.slice().sort((a, b) => b.avg - a.avg).slice(0, 8), (d) => `<div class="evo-item">${esc(d.strategy)} · ${esc(d.model || "—")} · promedio ${d.avg} · ${d.wins} vez/veces</div>`)}</section>
  <section class="evo-sec"><h3>🕸️ Grafo de conocimiento (${ev.graph.length})</h3>${evoList(ev.graph.slice().sort((a, b) => b.weight - a.weight).slice(0, 20), (g) => `<span class="evo-tag">${esc(g.a)} ↔ ${esc(g.b)}${g.weight > 1 ? " ×" + g.weight : ""}</span>`)}</section>
  <section class="evo-sec"><h3>🔭 Historial de descubrimientos (${ev.discoveries.length})</h3>${evoList(ev.discoveries.slice(-10).reverse(), (d) => `<div class="evo-item">${esc(d.text)}<div>${evoTime(d.at)}</div></div>`)}</section>`;
}

function evoExperHtml() {
  const ev = getEvolution();
  const gen = genomeList();
  return `<section class="evo-sec"><h3>🧪 Banco de pruebas cognitivo (${ev.experiments.length})</h3>
    ${evoList(ev.experiments.slice(-10).reverse(), (x) => `<div class="evo-item"><b>N${x.level}</b> · ${esc(x.strategy)} · ${esc(x.status)}${x.score != null ? " · puntaje " + x.score : ""}
      <div class="evo-muted">${esc(x.hypothesis)}</div>
      ${(x.worlds || []).map((w) => `<div class="evo-muted">🌐 ${esc(w)}</div>`).join("")}
      ${x.winner ? `<div>🏆 ${esc(x.winner)}</div>` : ""}
      <div>${esc(x.outcome)}</div>${evoTime(x.at)}</div>`)}</section>
  <section class="evo-sec"><h3>📏 Evaluación independiente de resultados (${ev.evals.length})</h3>
    ${evoList(ev.evals.slice(-10).reverse(), (e) => `<div class="evo-item"><b>${esc(e.agent || "")}</b> · puntaje ${e.score} · coherencia ${e.coherence} · fundamento ${e.grounding} · novedad ${e.novelty}<div class="evo-muted">${esc(e.method || "")}</div></div>`)}</section>
  <section class="evo-sec"><h3>📉 Self Benchmark</h3>
    ${(() => { const b = omegaView(room()).bench; return b ? `<div class="evo-kv"><span>Promedio móvil</span><b>${b.rolling}</b></div><div class="evo-kv"><span>Regresiones detectadas</span><b>${b.regressions}</b></div><div class="evo-muted">Últimos: ${b.history.join(" · ")}</div>` : evoEmpty(); })()}</section>
  <section class="evo-sec"><h3>🧯 Registro de errores y correcciones (${ev.errors.length})</h3>
    ${evoList(ev.errors.slice(-12).reverse(), (e) => `<div class="evo-item"><b>${esc(e.kind)}</b>: ${esc(e.message)}<div class="evo-muted">↳ Corrección: ${esc(e.correction)}</div>${evoTime(e.at)}</div>`)}</section>
  <section class="evo-sec"><h3>🧫 Genoma de errores (${gen.length})</h3>
    ${evoList(gen, (g) => `<div class="evo-item"><b>${esc(g.pattern)}</b> × ${g.count}<div class="evo-muted">${Object.entries(g.who || {}).map(([k, v]) => esc(k) + " (" + v + ")").join(", ")}</div></div>`)}</section>`;
}

function evoRendHtml() {
  const ev = getEvolution();
  const rows = modelTable();
  const cs = costSummary();
  const vers = ev.versions.slice().reverse();
  const cmp = architectureCompare();
  return `<section class="evo-sec"><h3>📊 Rendimiento por modelo · Model Intelligence</h3>
    ${rows.length ? `<table class="evo-table"><tr><th>Modelo</th><th>Cap.</th><th>Llam.</th><th>Éxito</th><th>Calidad</th><th>Lat.</th><th>Puntaje</th></tr>
    ${rows.map((m) => `<tr><td>${esc(m.provider)}<br>${esc(m.model)}</td><td>${esc(CAP_LABEL[m.capability])}</td><td>${m.calls}</td><td>${m.successRate}%</td><td>${m.avgQuality ?? "—"}</td><td>${m.avgLatency != null ? (m.avgLatency / 1000).toFixed(1) + "s" : "—"}</td><td>${m.composite}</td></tr>`).join("")}</table>` : evoEmpty()}
    <div class="evo-item"><b>Control de costos y latencia:</b> ${cs.calls} llamadas (${cs.ok} ok) · latencia promedio ${cs.avgLatency != null ? (cs.avgLatency / 1000).toFixed(1) + "s" : "—"} · ~${cs.inTok + cs.outTok} tokens · costo real <b>$0 (llaves gratis)</b> · referencia ~\$${cs.ref.toFixed(4)} USD · ${cs.slow} turnos lentos (>${cs.guard / 1000}s)</div>
    <div class="evo-item"><b>🛡️ Presupuesto de cómputo:</b> ${cs.extra} llamadas extra usadas en total · presión de límites (429, 3 min): ${cs.pressure}${cs.pressure >= 2 ? " · ⚠️ bajado a N1–N3" : ""}</div>
    ${evoList(ev.budget.log.slice(-4).reverse(), (b) => `<div class="evo-muted">N${b.level}: ${b.used}/${b.allowed} extra ${esc(b.detail || "")}</div>`)}
  </section>
  <section class="evo-sec"><h3>💡 Evoluciones propuestas</h3>
    ${evoList(ev.proposals.slice().reverse().slice(0, 10), (p) => `<div class="evo-item">${esc(p.text)}<div class="evo-muted">por ${esc(p.by || "—")} · ${esc(p.status === "pending" ? "pendiente" : p.status === "applied" ? "aplicada" : "descartada")}</div>
      ${p.status === "pending" ? `<div class="evo-row"><button class="btn btn-sm btn-primary" data-action="evo-apply" data-id="${p.id}">✅ Aplicar</button><button class="btn btn-sm" data-action="evo-discard" data-id="${p.id}">✖ Descartar</button></div>` : ""}</div>`)}
    <div class="evo-row"><button class="btn btn-sm" data-action="evo-propose">➕ Proponer evolución</button></div>
    ${(ev.applied || []).length ? `<div class="evo-item"><b>Aplicadas:</b>${ev.applied.map((a) => `<div class="evo-muted">• ${esc(a.text)}</div>`).join("")}</div>` : ""}
  </section>
  <section class="evo-sec"><h3>🏗️ Comparación de arquitecturas</h3>
    ${cmp.length ? `<table class="evo-table"><tr><th>Ver.</th><th>Modo</th><th>Orden</th><th>Agentes</th><th>Evol.</th><th>Calidad</th></tr>${cmp.slice().reverse().map((v) => `<tr><td>v${v.n}</td><td>${esc(v.mode || "")}</td><td>${esc(v.order || "")}</td><td>${v.agents}</td><td>${v.applied}</td><td>${v.perf && v.perf.avgScore != null ? v.perf.avgScore : "—"}</td></tr>`).join("")}</table>` : evoEmpty("Sin versiones todavía.")}</section>
  <section class="evo-sec"><h3>🗂️ Versionado y reversión</h3>
    <div class="evo-row"><button class="btn btn-sm" data-action="evo-snapshot">📸 Guardar versión actual</button></div>
    ${evoList(vers, (v) => `<div class="evo-item"><b>v${v.n}</b> · ${esc(v.label)} · ${(v.snapshot.agents || []).length} agentes · ${(v.snapshot.applied || []).length} evoluciones<div>${evoTime(v.at)}</div>
      <div class="evo-row"><button class="btn btn-sm" data-action="evo-revert" data-id="${v.id}">↩️ Revertir</button></div></div>`, "Sin versiones todavía. Se guardan al aplicar una evolución o con 📸.")}</section>`;
}


/* ---------------- 🖼️ Galería y 📷 fotos de perfil (v4.1) ---------------- */
function avatarHtml(a, cls) {
  if (a && a.avatar) return `<img class="avatar-img ${cls}" src="${esc(a.avatar)}" alt="">`;
  return esc((a && a.emoji) || "🙂");
}
function msgAvatarHtml(r, m) {
  if (m.hybrid) return esc(m.emoji || "🧬");
  const a = (r.agents || []).find((x) => x.id === m.agentId);
  if (a && a.avatar) return `<img class="avatar-img av-msg" src="${esc(a.avatar)}" alt="">`;
  return esc(m.emoji || "🙂");
}
function imageLinksFor(g) {
  if (Array.isArray(g.links) && g.links.length) return g.links.filter((l) => /^https:\/\//.test(l.url || ""));
  const e = encodeURIComponent(g.query || "");
  return [
    { label: "🔍 Google Imágenes", url: "https://www.google.com/search?tbm=isch&safe=active&q=" + e },
    { label: "📌 Pinterest", url: "https://www.pinterest.com/search/pins/?q=" + e },
    { label: "🦆 DuckDuckGo Imágenes", url: "https://duckduckgo.com/?iax=images&ia=images&kp=1&q=" + e },
    { label: "🅱️ Bing Imágenes", url: "https://www.bing.com/images/search?adlt=strict&q=" + e }
  ];
}
function galleryHtml(m) {
  const g = m.gallery;
  if (!g) return "";
  const imgs = (g.images || []).filter((x) => /^https:|^data:image\//.test(x.url || "")).slice(0, 4);
  const gUrl = /^https:\/\/www\.google\.com\//.test(g.googleUrl || "") ? g.googleUrl : "https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(g.query || "");
  return `<div class="img-gallery">
    ${imgs.length ? `<div class="img-strip">${imgs.map((x) => `<figure class="gal-item"><img src="${esc(x.url)}" data-full="${esc(x.full || x.url)}" alt="${esc(x.title || g.query)}" title="${esc(x.title || "")}" data-action="view-gallery" loading="lazy" referrerpolicy="no-referrer"><figcaption>${esc(String(x.title || "").slice(0, 40))}</figcaption></figure>`).join("")}</div>` : `<div class="small muted">🎨 Perchance no devolvió imagen para "${esc(g.query)}".</div>`}
    ${g.blocked ? `<div class="small muted">🚫 Imágenes no disponibles para esa búsqueda.</div>` : `<div class="search-links">${imageLinksFor(g).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join("")}</div>`}
    ${g.source && imgs.length ? `<span class="small muted"> · ${esc(g.source)}</span>` : ""}
  </div>`;
}
async function compressAvatar(file) {
  const dataUrl = await compressImage(file, 400, 0.9);
  const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = dataUrl; });
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;
  const out = Math.min(200, side);
  const c = document.createElement("canvas");
  c.width = out; c.height = out;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, out, out);
  ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
  return c.toDataURL("image/jpeg", 0.78);
}
function refreshAvatarPreview() {
  const p = $("#ag-avatar-preview");
  if (!p || !editingAgent) return;
  p.innerHTML = editingAgent.avatar ? `<img class="avatar-img" src="${esc(editingAgent.avatar)}" alt="Foto de perfil">` : `<span>${esc(editingAgent.emoji || "🙂")}</span>`;
  const rm = $("#ag-avatar-remove");
  if (rm) rm.classList.toggle("hidden", !editingAgent.avatar);
}
async function onAvatarPicked(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file || !editingAgent) return;
  try {
    editingAgent.avatar = await compressAvatar(file);
    refreshAvatarPreview();
  } catch {
    toast("No se pudo leer esa imagen.", "bad");
  }
}
document.addEventListener("change", (e) => { if (e.target && e.target.id === "avatar-input") onAvatarPicked(e); });


function defaultSearchLinks(q) {
  const e = encodeURIComponent(q || "");
  return [
    { label: "🔍 Google", url: "https://www.google.com/search?q=" + e },
    { label: "🦆 DuckDuckGo", url: "https://duckduckgo.com/?q=" + e },
    { label: "📰 Noticias", url: "https://news.google.com/search?q=" + e }
  ];
}
function isStopWord(text) {
  const t = String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[¡!¿?.,…]/g, "").trim();
  return t === "para" || t === "para ya" || t === "detente" || t === "detente ya" || t === "alto";
}

/* ---------------- Panel lateral ---------------- */
function openSheet(kind, tab = null) {
  if (!sheetKind) lastSheetFocus = document.activeElement;
  sheetKind = kind;
  if (tab) sheetTab = tab;
  $("#sheet").classList.remove("hidden");
  $("#sheet-backdrop").classList.remove("hidden");
  document.body.classList.add("sheet-open");
  renderSheet();
  requestAnimationFrame(() => {
    const first = $("#sheet .sheet-close") || $("#sheet button, #sheet input, #sheet textarea");
    if (first) first.focus({ preventScroll: true });
  });
}
function closeSheet() {
  sheetKind = null;
  $("#sheet").classList.add("hidden");
  $("#sheet-backdrop").classList.add("hidden");
  document.body.classList.remove("sheet-open");
  if (lastSheetFocus && document.contains(lastSheetFocus)) lastSheetFocus.focus({ preventScroll: true });
  lastSheetFocus = null;
}

function sheetShell(title, tabs, body) {
  return `<div class="sheet-head"><h2 id="sheet-title">${title}</h2><button class="sheet-close" data-action="close-sheet" aria-label="Cerrar">✕</button></div>
    ${tabs ? `<div class="sheet-tabs">${tabs.map(([k, l]) => `<button class="${sheetTab === k ? "active" : ""}" data-action="sheet-tab" data-tab="${k}">${l}</button>`).join("")}</div>` : ""}
    <div class="sheet-body">${body}</div>`;
}

function renderSheet() {
  const el = $("#sheet");
  if (!sheetKind) return;
  const scroll = el.querySelector(".sheet-body")?.scrollTop || 0;
  if (sheetKind === "home") el.innerHTML = homeSheetHtml();
  else if (sheetKind === "create") el.innerHTML = createSheetHtml();
  else if (sheetKind === "library") el.innerHTML = librarySheetHtml();
  else if (sheetKind === "general") el.innerHTML = generalSettingsHtml();
  else if (sheetKind === "room-settings") el.innerHTML = roomSettingsSheetHtml();
  else if (sheetKind === "room-menu") el.innerHTML = roomMenuHtml();
  else if (sheetKind === "settings") el.innerHTML = roomSettingsSheetHtml();
  else if (sheetKind === "pizarra") el.innerHTML = pizarraSheetHtml();
  else if (sheetKind === "rooms") el.innerHTML = librarySheetHtml();
  else if (sheetKind === "evo") el.innerHTML = evoSheetHtml();
  else if (sheetKind === "ensayo") { captureEnsayoDrafts(); el.innerHTML = ensayoSheetHtml(); }
  else if (sheetKind === "camino") { captureCaminoDrafts(); el.innerHTML = caminoSheetHtml(); }
  const body = el.querySelector(".sheet-body");
  if (body) body.scrollTop = scroll;
  const bf = $("#backup-file");
  if (bf) bf.addEventListener("change", onBackupFile);
  const hs = $("#hist-search");
  if (hs && !hs.dataset.bound) {
    hs.dataset.bound = "1";
    hs.addEventListener("input", () => {
      histQuery = hs.value;
      const box = $("#hist-results");
      if (box) box.innerHTML = histResultsHtml(histQuery);
    });
  }
  const st = $("#idb-stats");
  if (st) idbImageStats().then((s) => { const el = $("#idb-stats"); if (s && el) el.textContent = "📷 Fotos guardadas aparte (IndexedDB): " + s.count + " · ~" + s.kb + " KB. Así no se borran si falta espacio."; }).catch(() => {});
  const cmpA = $("#seed-cmp-a");
  const cmpB = $("#seed-cmp-b");
  if (cmpA && seedCompare) {
    cmpA.addEventListener("change", () => { seedCompare.aId = cmpA.value; renderSheet(); });
  }
  if (cmpB && seedCompare) {
    cmpB.addEventListener("change", () => { seedCompare.bId = cmpB.value; renderSheet(); });
  }
}


/* ---------------- 🏠 Casa ordenada (v4.9) ----------------
   Dos alcances, menús cortos:
   - General: crear, biblioteca y ajustes de toda la app (APIs, datos, avanzado).
   - Sala: ajustes rápidos, agentes, pizarra y acciones de ESA plática. */
function menuRow(action, icon, title, sub = "", tab = "", badge = "") {
  return `<button class="menu-row" data-action="${action}"${tab ? ` data-tab="${esc(tab)}"` : ""}>
    <span class="menu-icon" aria-hidden="true">${icon}</span>
    <span class="menu-copy"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>
    ${badge ? `<span class="menu-badge">${esc(badge)}</span>` : ""}
    <span class="menu-chevron" aria-hidden="true">›</span>
  </button>`;
}

function libraryCounts() {
  return {
    salas: state.rooms.length,
    ensayos: ensureEnsayos(state).length,
    caminos: ensureCaminos(state).length,
    semillas: ensureSeeds(state).length,
    entregables: state.rooms.reduce((n, r) => n + (r.deliverables || []).length, 0)
  };
}

function homeSheetHtml() {
  const c = libraryCounts();
  const keys = countConfiguredKeys();
  const r = room();
  const body = `
    <p class="sheet-intro">Todo en su cuarto, sin dar vueltas.</p>
    <section class="menu-section" aria-labelledby="home-create-h">
      <h3 id="home-create-h">Crear</h3>
      <div class="menu-list">
        ${menuRow("open-create", "＋", "Crear algo nuevo", "Plática, ensayo o camino")}
      </div>
    </section>
    <section class="menu-section" aria-labelledby="home-library-h">
      <h3 id="home-library-h">Tus cosas</h3>
      <div class="menu-list">
        ${menuRow("open-library", "💬", "Salas", "Tus pláticas guardadas", "salas", String(c.salas))}
        ${menuRow("open-library", "🎭", "Ensayos", "Lo que practicaste antes de hacerlo", "ensayos", String(c.ensayos))}
        ${menuRow("open-library", "🧭", "Caminos", "Metas y rutas guardadas", "caminos", String(c.caminos))}
        ${menuRow("open-library", "🌱", "Semillas", "Ideas destiladas para seguir creciendo", "semillas", String(c.semillas))}
        ${menuRow("open-library", "🔎", "Buscar y entregables", "Encuentra mensajes y trabajos terminados", "buscar", String(c.entregables))}
      </div>
    </section>
    <section class="menu-section" aria-labelledby="home-general-h">
      <h3 id="home-general-h">General</h3>
      <div class="menu-list">
        ${menuRow("open-general", "⚙️", "Ajustes generales", keys.total ? `${keys.total} llave${keys.total === 1 ? "" : "s"} configurada${keys.total === 1 ? "" : "s"} · datos y app` : "APIs, datos y app", "apis", keys.total ? "" : "Faltan llaves")}
      </div>
    </section>`;
  return sheetShell("🏠 Menú general", null, body);
}

function createSheetHtml() {
  const preset = ROOM_PRESETS[createDraft.preset] || ROOM_PRESETS.blanco;
  const body = `
    <p class="sheet-intro">Empieza aquí, sin buscar la puerta.</p>
    <section class="card create-hero" aria-labelledby="create-chat-h">
      <h3 id="create-chat-h">💬 Nueva plática</h3>
      <label class="field-label" for="create-topic">1. Tema</label>
      <textarea id="create-topic" class="text-input ens-input" rows="2" maxlength="300" placeholder="Ej. ¿Vale la pena emprender en 2027?">${esc(createDraft.topic)}</textarea>
      <div class="field-label" id="create-preset-label">2. Plantilla y agentes</div>
      <div class="preset-grid" role="group" aria-labelledby="create-preset-label">
        ${Object.values(ROOM_PRESETS).map((pr) => `<button class="preset ${pr.id === preset.id ? "active" : ""}" data-action="create-preset" data-preset="${pr.id}" aria-pressed="${pr.id === preset.id}"><span class="pe" aria-hidden="true">${pr.emoji}</span><b>${esc(pr.name)}</b><small>${esc(pr.desc)}</small></button>`).join("")}
      </div>
      <div class="create-agents" aria-label="Agentes de la plantilla elegida">
        ${preset.agents.map((a) => `<span class="create-agent" style="--c:${esc(a.color)}"><span aria-hidden="true">${esc(a.emoji)}</span> ${esc(a.name)}</span>`).join("")}
      </div>
      <p class="help">3. Entras a la sala y tocas <b>▶ Iniciar</b>. Ahí mismo puedes ajustar ambiente, ritmo y agentes.</p>
      <button class="btn btn-primary btn-full btn-lg" data-action="create-room-flow">Crear sala y entrar</button>
    </section>
    <section class="menu-section" aria-labelledby="create-more-h">
      <h3 id="create-more-h">También puedes crear</h3>
      <div class="menu-list">
        ${menuRow("create-ensayo", "🎭", "Nuevo ensayo", "Practica algo antes de hacerlo en la vida real")}
        ${menuRow("create-camino", "🧭", "Nuevo camino", "Arma una ruta paso a paso hacia una meta")}
      </div>
    </section>`;
  return sheetShell("＋ Crear", null, body);
}

function roomsListHtml() {
  const rooms = [...state.rooms].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return `<div class="row between section-head"><h3>💬 Tus salas (${rooms.length})</h3><button class="btn btn-sm btn-primary" data-action="open-create">＋ Nueva</button></div>` +
    rooms.map((r) => {
      const active = r.id === state.activeRoomId;
      const n = r.messages.filter((m) => m.role === "agent").length;
      return `<div class="card hist-item ${active ? "active" : ""}">
        <div class="row between"><b>${esc(r.emoji || "💬")} ${esc(r.name)}</b>${active ? `<span class="active-dot">● Activa</span>` : ""}</div>
        <div class="small">${r.topic ? esc(r.topic) : `<span class="muted">Sin tema</span>`}</div>
        <div class="small muted">${n} mensajes · ${fmtDate(r.updatedAt)}</div>
        <div class="row card-actions">
          ${active ? `<button class="btn btn-sm btn-primary" data-action="close-sheet">Volver a esta sala</button>` : `<button class="btn btn-sm btn-primary" data-action="open-room" data-id="${r.id}">▶ Abrir</button>`}
          <button class="btn btn-sm" data-action="dup-room" data-id="${r.id}">📑 Duplicar</button>
          <button class="btn btn-sm btn-danger" data-action="delete-room" data-id="${r.id}">🗑️ Borrar</button>
        </div></div>`;
    }).join("");
}

function searchLibraryHtml() {
  const delivs = state.rooms.flatMap((r) => (r.deliverables || []).map((d) => ({ d, roomName: r.name, roomEmoji: r.emoji }))).reverse();
  return `<div class="card"><h3>🔎 Buscar en el historial</h3>
      <label class="sr-only" for="hist-search">Buscar en todas tus salas</label>
      <input id="hist-search" class="hist-search" type="search" placeholder="Busca una palabra en todas tus salas…" autocomplete="off" value="${esc(histQuery)}" />
      <div id="hist-results" class="hist-results">${histResultsHtml(histQuery)}</div>
      <span class="help">Encuentra mensajes, salas y entregables aunque escribas sin acentos o con algún error.</span></div>
    <div class="row between section-head"><h3>📦 Entregables (${delivs.length})</h3></div>
    ${delivs.length ? delivs.map(({ d, roomName, roomEmoji }) => `<div class="small muted deliverable-room">${esc(roomEmoji || "💬")} ${esc(roomName)}</div>` + deliverableCardHtml(d)).join("") : `<div class="card"><div class="small muted">Todavía no hay entregables terminados.</div></div>`}`;
}

function librarySheetHtml() {
  const c = libraryCounts();
  const tabs = [["salas", `💬 Salas (${c.salas})`], ["ensayos", `🎭 Ensayos (${c.ensayos})`], ["caminos", `🧭 Caminos (${c.caminos})`], ["semillas", `🌱 Semillas (${c.semillas})`], ["buscar", "🔎 Buscar"]];
  if (!tabs.some(([k]) => k === sheetTab)) sheetTab = "salas";
  let body = "";
  if (sheetTab === "salas") body = roomsListHtml();
  else if (sheetTab === "ensayos") {
    const list = ensureEnsayos(state).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    body = `<div class="row between section-head"><h3>🎭 Ensayos guardados (${list.length})</h3><button class="btn btn-sm btn-primary" data-action="create-ensayo">➕ Nuevo</button></div>` +
      (list.length ? list.map((e) => ensayoCardHtml(e)).join("") : `<div class="card"><div class="small muted">Todavía no hay ensayos.</div></div>`);
  } else if (sheetTab === "caminos") {
    const list = ensureCaminos(state).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    body = `<div class="row between section-head"><h3>🧭 Caminos guardados (${list.length})</h3><button class="btn btn-sm btn-primary" data-action="create-camino">➕ Nuevo</button></div>` +
      (list.length ? list.map(camCardHtml).join("") : `<div class="card"><div class="small muted">Todavía no hay caminos.</div></div>`);
  } else if (sheetTab === "semillas") body = semillasTabHtml();
  else if (sheetTab === "buscar") body = searchLibraryHtml();
  return sheetShell("🗂️ Biblioteca", tabs, body);
}

function generalSettingsHtml() {
  const keys = countConfiguredKeys();
  const body = `
    <p class="sheet-intro">Lo que afecta a toda la app. Lo de cada plática vive dentro de su sala.</p>
    <details class="settings-group" ${keys.total === 0 || sheetTab === "apis" ? "open" : ""}>
      <summary><span>🔑 APIs y llaves</span><small>${keys.total ? `${keys.total} configurada${keys.total === 1 ? "" : "s"}` : "Faltan llaves"}</small></summary>
      <div class="settings-group-body">${keysSettingsHtml()}</div>
    </details>
    <details class="settings-group">
      <summary><span>💾 Datos y respaldo</span><small>Exportar o importar</small></summary>
      <div class="settings-group-body">${dataSettingsHtml()}</div>
    </details>
    <details class="settings-group">
      <summary><span>📲 App</span><small>Instalar y acerca de</small></summary>
      <div class="settings-group-body">${appSettingsHtml()}</div>
    </details>
    <details class="settings-group">
      <summary><span>🧬 Avanzado</span><small>Evolution X</small></summary>
      <div class="settings-group-body">
        <div class="card"><h3>🧬 Evolution X</h3>
          <p class="small muted">Memoria, experimentos, rendimiento de modelos y versiones. Es el laboratorio de la casa: está aquí para no estorbar en la plática.</p>
          <button class="btn btn-full" data-action="open-evo">Abrir Evolution X</button>
        </div>
      </div>
    </details>`;
  return sheetShell("⚙️ Ajustes generales", null, body);
}

function roomSettingsSheetHtml() {
  const tabs = [["sala", "🎛️ Esta sala"], ["agentes", "🧑‍🤝‍🧑 Agentes"], ["pizarra", "📝 Pizarra"]];
  if (!tabs.some(([k]) => k === sheetTab)) sheetTab = "sala";
  let body = "";
  if (sheetTab === "sala") body = salaSettingsHtml();
  else if (sheetTab === "agentes") body = agentsSettingsHtml();
  else if (sheetTab === "pizarra") return pizarraSheetHtml();
  return sheetShell("🎛️ Ajustes de esta sala", tabs, body);
}

function roomMenuHtml() {
  const r = room();
  const body = `
    <p class="sheet-intro">${esc(r.emoji || "💬")} <b>${esc(r.name)}</b>${r.topic ? ` · ${esc(r.topic)}` : ""}</p>
    <div class="menu-list">
      ${menuRow("open-room-settings", "🎛️", "Ajustes rápidos", "Ambiente, pausa, largo y orden", "sala")}
      ${menuRow("open-room-settings", "🧑‍🤝‍🧑", "Agentes de esta sala", "Editar, silenciar o agregar", "agentes")}
      ${menuRow("open-pizarra", "📝", "Pizarra y tareas", "Notas, votos y entregables", "pizarra", pizarraCount(r) ? String(pizarraCount(r)) : "")}
      ${menuRow("open-pizarra", "🌱", "Semilla de esta sala", "Destilar o plantar una idea", "semillas")}
      ${menuRow("rename-room", "✏️", "Renombrar sala")}
      ${menuRow("share-conv", "📤", "Compartir conversación")}
      ${menuRow("copy-conv", "📋", "Copiar conversación")}
      ${menuRow("export-md", "⬇", "Exportar Markdown", "Archivo .md")}
      ${menuRow("export-txt", "⬇", "Exportar texto", "Archivo .txt")}
      ${menuRow("clear", "🧹", "Limpiar conversación", "Borra los mensajes de esta sala")}
    </div>`;
  return sheetShell("⋯ Esta sala", null, body);
}

function settingsSheetHtml() {
  // Compatibilidad: los ajustes viejos ahora viven separados por alcance.
  if (sheetTab === "llaves" || sheetTab === "mas" || sheetTab === "apis") return generalSettingsHtml();
  return roomSettingsSheetHtml();
}

function salaSettingsHtml() {
  const r = room();
  const on = toolsEnabled();
  const keys = countConfiguredKeys();
  return `
    <p class="sheet-intro">Solo afecta a <b>${esc(r.name)}</b>. Las APIs están en Ajustes generales.</p>
    ${keys.total === 0 ? `<div class="notice">🔑 Faltan llaves para que los agentes contesten. <button class="btn btn-sm" data-action="open-general" data-tab="apis">Ir a APIs</button></div>` : ""}
    <div class="card"><h3>Ambiente</h3><div class="seg">
      ${Object.entries(MODES).map(([k, m]) => `<button class="${r.mode === k ? "active" : ""}" data-action="set-mode" data-mode="${k}">${m.label}</button>`).join("")}
    </div></div>
    <div class="card"><h3>⏱️ Pausa entre turnos</h3><div class="seg">
      ${DELAYS.map((d) => `<button class="${r.delay === d ? "active" : ""}" data-action="set-delay" data-val="${d}">${d}s</button>`).join("")}
    </div></div>
    <div class="card"><h3>📏 Largo de respuestas</h3><div class="seg">
      ${Object.entries(LENGTHS).map(([k, l]) => `<button class="${r.length === k ? "active" : ""}" data-action="set-length" data-val="${k}">${l.label}</button>`).join("")}
    </div></div>
    <div class="card"><h3>🔁 Orden de turnos</h3><div class="seg">
      <button class="${r.order === "round" ? "active" : ""}" data-action="set-order" data-val="round">Por turnos</button>
      <button class="${r.order === "dynamic" ? "active" : ""}" data-action="set-order" data-val="dynamic">Dinámico</button>
    </div><span class="help">Toca un agente arriba de la conversación para darle la palabra.</span></div>
    <div class="card"><div class="switch-row"><div><h3 style="margin:0">🛠️ Herramientas</h3><span class="help">Buscar en internet, calculadora, pizarra y votos.</span></div>
      <button class="switch ${on ? "on" : ""}" data-action="toggle-tools" aria-label="Herramientas"></button></div></div>
    <div class="card"><h3>🕷️ Recolector web libre</h3>
      <p class="small muted">Pega una URL: recolecta solo el texto útil, lo compacta en tu cel (cero tokens), un solo agente lo analiza y queda guardado en tu archivo local. Sin filtros.</p>
      <button class="btn btn-full" data-action="open-recolector">🕷️ Recolectar una página</button></div>
    `;
}

function agentsSettingsHtml() {
  const r = room();
  return `
    <div class="card"><div class="row between"><h3 style="margin:0">${esc(r.emoji || "💬")} ${esc(r.name)}</h3><button class="btn btn-sm" data-action="rename-room">✏️ Renombrar</button></div>
      <span class="help">${activeAgents(r).length} activos de ${r.agents.length} · máximo ${MAX_AGENTS}</span></div>
    ${r.agents.map((a) => `
      <div class="card agent-card ${a.muted ? "muted-agent" : ""}" style="--c:${esc(a.color)}">
        <div class="row between">
          <div>${avatarHtml(a, "av-list")} <b style="color:${esc(a.color)}">${esc(a.name)}</b> <span class="muted small">${esc(a.title || "")}</span></div>
          <button class="btn btn-sm" data-action="toggle-mute" data-id="${a.id}">${a.muted ? "🔇 Silenciado" : "🔊 Activo"}</button>
        </div>
        ${a.stance ? `<div class="small" style="margin-top:4px"><b>Postura:</b> ${esc(a.stance)}</div>` : ""}
        <div class="small muted" style="margin-top:4px">${esc(a.personality)}</div>
        <div class="row" style="margin-top:8px">
          <button class="btn btn-sm" data-action="edit-agent" data-id="${a.id}">✏️ Editar</button>
          <button class="btn btn-sm btn-danger" data-action="delete-agent" data-id="${a.id}">🗑️ Borrar</button>
        </div>
      </div>`).join("")}
    <button class="btn btn-primary btn-full" data-action="add-agent" ${r.agents.length >= MAX_AGENTS ? "disabled" : ""}>➕ Agregar agente</button>
    <p class="help">Todos los personajes son adultos.</p>`;
}

function keysSettingsHtml() {
  const k = loadApiKeys();
  const prefs = loadApiPrefs();
  const c = countConfiguredKeys();
  return `
    <div class="card">
      <h3>🔑 Tus llaves gratis</h3>
      <p class="small muted">Se guardan solo en este celular. Tienes ${c.groq} Groq · ${c.gemini} Gemini · ${c.openrouter} OpenRouter.</p>
      ${c.total === 0 ? `<div class="notice">Consigue una gratis en <b>console.groq.com</b> o <b>aistudio.google.com</b> y pégala aquí.</div>` : ""}
      <div class="form-group"><label for="api-groq">Groq (una por línea)</label>
        <textarea id="api-groq" class="textarea-input mono" rows="4" placeholder="Pega tus llaves de Groq">${esc(k.groqKeys.join("\n"))}</textarea></div>
      <div class="form-group"><label for="api-gemini">Gemini (una por línea)</label>
        <textarea id="api-gemini" class="textarea-input mono" rows="3" placeholder="Pega tus llaves de Gemini">${esc(k.geminiKeys.join("\n"))}</textarea></div>
      <div class="form-group"><label for="api-openrouter">OpenRouter (opcional)</label>
        <input id="api-openrouter" type="password" class="text-input mono" value="${esc(k.openRouterKey)}" placeholder="Opcional" autocomplete="off" />
        <input id="api-or-model" class="text-input mono" style="margin-top:6px" value="${esc(prefs.openRouterModel)}" /></div>
      <div class="form-group"><label for="api-pref">Proveedor preferido</label>
        <select id="api-pref" class="select-input">
          <option value="auto" ${prefs.preferredProvider === "auto" ? "selected" : ""}>Automático</option>
          <option value="groq" ${prefs.preferredProvider === "groq" ? "selected" : ""}>Groq primero</option>
          <option value="gemini" ${prefs.preferredProvider === "gemini" ? "selected" : ""}>Gemini primero</option>
          <option value="openrouter" ${prefs.preferredProvider === "openrouter" ? "selected" : ""}>OpenRouter primero</option>
        </select></div>
      <div class="row">
        <button class="btn btn-primary" data-action="save-keys">💾 Guardar</button>
        <button class="btn" data-action="test-keys">🧪 Probar llaves</button>
      </div>
      <div class="test-results" id="test-results"></div>
    </div>`;
}

function dataSettingsHtml() {
  return `
    <div class="card"><h3>💾 Respaldo</h3>
      <p class="small muted">Salas, agentes, ensayos, caminos, semillas e historial. No incluye tus llaves.</p>
      <div class="row">
        <button class="btn" data-action="backup-export">⬇ Exportar JSON</button>
        <button class="btn" data-action="share-backup">📤 Compartir respaldo</button>
        <label class="btn">⬆ Importar<input id="backup-file" type="file" accept="application/json,.json" class="hidden" /></label>
      </div>
      <p class="help" id="idb-stats">📷 Las fotos también se guardan aparte para que no se borren si falta espacio.</p></div>`;
}

function appSettingsHtml() {
  return `
    <div class="card"><h3>📲 Instalar como app</h3>
      <button class="btn install-pwa-btn" data-action="install-pwa">📲 Instalar</button>
      <p class="help">Si no aparece: en Chrome toca ⋮ → Instalar app.</p></div>
    <div class="card"><h3>🪞 Autoevaluación de la casa</h3>
      <p class="small muted">Sala IA se mira al espejo: salas, agentes con memoria viva, entregables, caminos y qué sigue flojo.</p>
      <button class="btn" data-action="self-eval">🪞 Evaluarme</button></div>
    <div class="card"><h3>🎨 Generador de imágenes de la casa</h3><p class="small muted">Hecho por nosotros: Casual Photo, Square, 4 imágenes, sin filtro PG-13 y anti-deformaciones.</p><a class="btn" href="./generador.html" target="_blank" rel="noopener">🎨 Abrir generador</a></div>
    <div class="card"><h3>ℹ️ Sala IA v4.9.23</h3>
      <p class="small muted">Casa ordenada: crea desde ＋, encuentra todo en Biblioteca, configura lo general en Ajustes generales y lo de cada plática dentro de su sala.</p></div>`;
}

function moreSettingsHtml() {
  return dataSettingsHtml() + appSettingsHtml();
}

function seedCompareCardHtml() {
  if (!seedCompare) return "";
  const vers = getChainVersions(state, seedCompare.chainId);
  const pool = vers.length >= 2 ? vers : ensureSeeds(state);
  if (pool.length < 2) return "";
  const seedA = pool.find((s) => s.id === seedCompare.aId) || pool[0];
  const seedB = pool.find((s) => s.id === seedCompare.bId) || pool[pool.length - 1];
  const rows = compareSeeds(seedA, seedB);
  const opt = (s, sel) => `<option value="${esc(s.id)}" ${s.id === sel.id ? "selected" : ""}>v${esc(s.version || 1)} · ${esc(fmtDate(s.createdAt))}</option>`;
  return `<div class="card seed-cmp-card">
    <div class="row between"><h3 style="margin:0">⚖️ Comparar versiones</h3><button class="btn btn-sm" data-action="seed-cmp-close">✕ Cerrar</button></div>
    <div class="small muted" style="margin:4px 0 8px">${esc(seedB.topic || seedA.topic || "")}</div>
    <div class="seed-cmp-pickers">
      <label class="small">Antes<select id="seed-cmp-a" class="text-input">${pool.map((s) => opt(s, seedA)).join("")}</select></label>
      <label class="small">Después<select id="seed-cmp-b" class="text-input">${pool.map((s) => opt(s, seedB)).join("")}</select></label>
    </div>
    ${rows.map((row) => `<div class="seed-cmp-row">
      <div class="row between"><b>${esc(row.label)}</b><span class="seed-pill ${row.changed ? "changed" : "same"}">${row.changed ? "🔄 Cambió" : "= Igual"}</span></div>
      <div class="seed-cmp-val"><span class="seed-vtag">v${esc(seedA.version || 1)}</span> ${esc(row.a || "—")}</div>
      <div class="seed-cmp-val after"><span class="seed-vtag">v${esc(seedB.version || 1)}</span> ${esc(row.b || "—")}</div>
    </div>`).join("")}
    ${seedB.cambios ? `<div class="seed-diff-box"><b>🔄 Resumen de cambios (v${esc(seedB.version || 1)}):</b> ${esc(seedB.cambios)}</div>` : ""}
  </div>`;
}

function semillasTabHtml() {
  const r = room();
  const chains = getSeedChains(state);
  const realCount = realMessagesOf(r).length;
  const match = findMatchingSeed(state, r.topic || r.name, r.plantedSeed || null);
  const btnLabel = seedBusy
    ? "⏳ Destilando semilla…"
    : match
      ? `🌱 Evolucionar semilla → v${(match.version || 1) + 1}`
      : "🌱 Crear semilla de esta sala";

  const topCard = `<div class="card seed-hero">
    <div class="row between"><h3 style="margin:0">🌱 La Semilla</h3><span class="small muted">${ensureSeeds(state).length} guardada${ensureSeeds(state).length === 1 ? "" : "s"}</span></div>
    <p class="small muted" style="margin:6px 0 8px">Destila lo que realmente se dijo en una conversación (sin inventar datos) para seguir creciendo la idea entre sesiones sin repetir lo mismo.</p>
    ${r.plantedSeed ? `<div class="seed-active-tag">🌱 Esta sala continúa desde <b>v${esc(r.plantedSeed.version || 1)}</b> (${esc(r.plantedSeed.topic || "semilla")})</div>` : ""}
    <button class="btn btn-primary btn-full" data-action="seed-create" ${seedBusy || realCount < 2 ? "disabled" : ""}>${esc(btnLabel)}</button>
    ${realCount < 2 ? `<span class="help">Platica al menos 2 mensajes en la sala para sacar semilla. También se guarda sola al tocar ⏹ Detener.</span>` : `<span class="help">Se actualiza sola cuando tocas ⏹ Detener, o cuando quieras aquí.</span>`}
  </div>`;

  const listHtml = chains.length
    ? chains.map((ch) => {
        const s = ch.latest;
        const nVers = ch.versions.length;
        const expanded = seedOpenChain === ch.chainId;
        const prevV = Math.max(1, (s.version || 2) - 1);
        return `<div class="card seed-card">
          <div class="seed-head">
            <div class="seed-title"><b>${esc(s.topic || "Sin tema")}</b></div>
            <div class="seed-meta">
              <span class="seed-vtag">v${esc(s.version || 1)}</span>
              <span class="small muted">${esc(fmtDate(s.createdAt))} · ${s.method === "llm" ? "✨ IA" : "⚙️ Local"}</span>
            </div>
          </div>
          <div class="seed-field"><b>📍 Dónde se quedó</b><div>${esc(s.resumen || "—")}</div></div>
          <div class="seed-field"><b>💡 Idea más fuerte</b><div>${esc(s.ideaFuerte || "—")}</div></div>
          <div class="seed-field"><b>⚡ Desacuerdo abierto</b><div>${esc(s.desacuerdo || "—")}</div></div>
          <div class="seed-field"><b>❓ Pregunta clave</b><div>${esc(s.preguntaClave || "—")}</div></div>
          <div class="seed-field"><b>📱 Siguiente paso</b><div>${esc(s.siguientePaso || "—")}</div></div>
          ${s.cambios ? `<div class="seed-diff-box"><b>🔄 Qué cambió desde v${esc(prevV)}:</b> ${esc(s.cambios)}</div>` : ""}
          <div class="row seed-actions">
            <button class="btn btn-sm btn-primary" data-action="seed-plant" data-id="${esc(s.id)}">🌱 Plantar</button>
            ${nVers >= 2 ? `<button class="btn btn-sm" data-action="seed-cmp-open" data-chain="${esc(ch.chainId)}">⚖️ Comparar</button>` : ""}
            ${nVers >= 2 ? `<button class="btn btn-sm" data-action="seed-toggle-chain" data-chain="${esc(ch.chainId)}">${expanded ? "▲ Ocultar" : "📜 Historial (" + nVers + ")"}</button>` : ""}
            <button class="btn btn-sm" data-action="seed-copy" data-id="${esc(s.id)}">📋 Copiar</button>
            <button class="btn btn-sm" data-action="seed-share" data-id="${esc(s.id)}">📤 Compartir</button>
            <button class="btn btn-sm btn-danger" data-action="seed-del" data-id="${esc(s.id)}">🗑️</button>
          </div>
          ${expanded && nVers >= 2 ? `<div class="seed-history">
            ${[...ch.versions].reverse().map((v) => `<div class="seed-hist-item">
              <div class="row between"><span><span class="seed-vtag">v${esc(v.version || 1)}</span> ${v.parentId ? `<span class="small muted">viene de v${esc(Math.max(1, (v.version || 2) - 1))}</span>` : `<span class="small muted">origen</span>`}</span><span class="small muted">${esc(fmtDate(v.createdAt))}</span></div>
              <div class="small" style="margin-top:4px"><b>💡</b> ${esc(v.ideaFuerte || "")}</div>
              <div class="small" style="margin-top:2px"><b>⚡</b> ${esc(v.desacuerdo || "")}</div>
              ${v.cambios ? `<div class="small muted" style="margin-top:2px">🔄 ${esc(v.cambios)}</div>` : ""}
              <div class="row" style="margin-top:6px">
                <button class="btn btn-sm" data-action="seed-plant" data-id="${esc(v.id)}">🌱 Plantar v${esc(v.version || 1)}</button>
                <button class="btn btn-sm" data-action="seed-copy" data-id="${esc(v.id)}">📋</button>
                <button class="btn btn-sm btn-danger" data-action="seed-del" data-id="${esc(v.id)}">🗑️</button>
              </div>
            </div>`).join("")}
          </div>` : ""}
        </div>`;
      }).join("")
    : `<div class="card"><div class="small muted">Todavía no hay semillas. Empieza una plática y toca ⏹ Detener (o el botón de arriba) para crear la primera.</div></div>`;

  return topCard + seedCompareCardHtml() + listHtml;
}

function pizarraSheetHtml() {
  const r = room();
  const seedsCount = ensureSeeds(state).length;
  const tabs = [["pizarra", "📝 Pizarra"], ["semillas", "🌱 Semilla"]];
  if (!tabs.some(([k]) => k === sheetTab)) sheetTab = "pizarra";
  if (sheetTab === "semillas") return sheetShell("🌱 Semilla de esta sala", tabs, semillasTabHtml());

  const tally = voteTally(r);
  const total = (r.votes || []).length;
  const notes = [...(r.board || [])].reverse();
  const tasks = r.tasks || [];
  const pend = tasks.filter((t) => t.status !== "done").length;
  const delivs = [...(r.deliverables || [])].reverse();
  const draft = ($("#task-input")?.value) || "";
  return sheetShell("📝 Pizarra de esta sala", tabs, `
    <div class="card tasks-card"><div class="row between"><h3 style="margin:0">✅ Mis Tareas</h3><span class="small muted">${pend} pendiente${pend === 1 ? "" : "s"} · ${tasks.length - pend} hecha${tasks.length - pend === 1 ? "" : "s"}</span></div>
      <div class="task-add"><textarea id="task-input" class="textarea-input" rows="2" maxlength="1200" placeholder="Escribe una tarea (o varias, una por línea)">${esc(draft)}</textarea>
        <button class="btn btn-primary" data-action="add-task">➕ Agregar</button></div>
      <span class="help">Tú pones las tareas. En modo 🤖 Autónomo el equipo las trabaja en orden. También puedes escribir <b>/tarea ...</b> abajo.</span>
      <div class="task-list">${tasks.length ? tasks.map((t) => `<div class="task-item ${t.status === "done" ? "done" : ""}">
          <button class="task-check" data-action="toggle-task" data-id="${esc(t.id)}" aria-label="Marcar">${t.status === "done" ? "✅" : "⬜"}</button>
          <div class="task-text"><b>#${t.n}</b> ${esc(t.text)}${t.doneBy ? ` <span class="small muted">· ${esc(t.doneBy)}</span>` : ""}${t.by && t.by !== "Alfredo" ? ` <span class="small muted">· propuesta por ${esc(t.by)}</span>` : ""}</div>
          <button class="task-del" data-action="delete-task" data-id="${esc(t.id)}" aria-label="Borrar tarea">✕</button>
        </div>`).join("") : `<div class="muted small" style="margin-top:8px">Todavía no hay tareas. Escribe la primera arriba.</div>`}</div>
      ${r.mode !== "autonomous" && pend ? `<button class="btn btn-full" style="margin-top:8px" data-action="go-autonomous">🤖 Trabajar mis tareas en modo Autónomo</button>` : ""}
    </div>
    <div class="card"><h3>📦 Entregables</h3>
      ${delivs.length ? delivs.map(deliverableCardHtml).join("") : `<div class="muted small">Aquí aparecen los trabajos terminados que entregue el equipo.</div>`}
    </div>
    <div class="row" style="margin-bottom:10px">
      <button class="btn" data-action="copy-pizarra">📋 Copiar resumen</button>
      <button class="btn btn-danger" data-action="clear-pizarra">🧹 Vaciar</button>
    </div>
    <div class="card"><h3>🗳️ Votación</h3>
      ${tally.length ? tally.map((t) => `<div class="vote-row"><div class="vote-label"><b>${esc(t.option)}</b><span>${t.voters.length}</span></div>
        <div class="vote-bar"><div class="vote-fill" style="width:${Math.round((t.voters.length / Math.max(1, total)) * 100)}%"></div></div>
        <div class="small muted">${t.voters.map((v) => esc(v.emoji || "") + " " + esc(v.by)).join(" · ")}</div></div>`).join("") : `<div class="muted small">Nadie ha votado todavía.</div>`}
    </div>
    <div class="card"><h3>📌 Notas</h3>
      ${notes.length ? notes.map((n) => `<div class="note-item" style="--c:${esc(n.color || "#7c5cff")}"><div>${esc(n.text)}</div><div class="by">${esc(n.emoji || "")} ${esc(n.by)}</div></div>`).join("") : `<div class="muted small">La pizarra está vacía. Los agentes anotan aquí ideas clave.</div>`}
    </div>`);
}

let histQuery = "";
function histResultsHtml(q) {
  if (String(q || "").trim().length < 2) return "";
  let hits = [];
  try { hits = searchHistory(state, q); } catch { return '<div class="small muted">No se pudo buscar.</div>'; }
  if (!hits.length) return '<div class="small muted">Sin resultados para "' + esc(q) + '".</div>';
  return '<div class="small muted">' + hits.length + ' resultado' + (hits.length === 1 ? "" : "s") + '</div>' + hits.map((h) =>
    '<button class="hist-hit" data-action="jump-msg" data-room="' + esc(h.roomId) + '" data-mid="' + esc(h.msgId) + '">' +
      '<span class="small"><b>' + esc(h.roomEmoji) + ' ' + esc(h.roomName) + '</b> · ' + esc(h.who) + (h.at ? " · " + esc(fmtDate(h.at)) : "") + '</span>' +
      '<span class="hist-snip">' + esc(h.snippet) + '</span>' +
    '</button>').join("");
}

function roomsSheetHtml() {
  sheetTab = "salas";
  return librarySheetHtml();
}

/* ---------------- Agentes: editor ---------------- */
let editingAgent = null;
function openAgentEditor(agent) {
  editingAgent = agent ? { ...agent } : { ...newAgentFrom({ name: "", emoji: AGENT_EMOJIS[Math.floor(Math.random() * AGENT_EMOJIS.length)], color: AGENT_COLORS[room().agents.length % AGENT_COLORS.length] }), isNew: true };
  const a = editingAgent;
  openModal(`
    <h2>${a.isNew ? "➕ Nuevo agente" : "✏️ Editar agente"}</h2>
    <div class="form-group"><label>Nombre</label><input id="ag-name" class="text-input" maxlength="30" value="${esc(a.name)}" placeholder="Ej. Karla" /></div>
    <div class="form-group"><label>Apodo / título</label><input id="ag-title" class="text-input" maxlength="40" value="${esc(a.title || "")}" placeholder="Ej. La Abogada del Diablo" /></div>
    <div class="form-group"><label>📷 Foto de perfil</label>
      <div class="avatar-edit">
        <div class="avatar-preview" id="ag-avatar-preview" style="--c:${esc(a.color)}">${a.avatar ? `<img class="avatar-img" src="${esc(a.avatar)}" alt="Foto de perfil">` : `<span>${esc(a.emoji || "🙂")}</span>`}</div>
        <div class="avatar-edit-btns">
          <button type="button" class="btn btn-sm" data-action="pick-avatar">📷 Subir foto</button>
          <button type="button" class="btn btn-sm ${a.avatar ? "" : "hidden"}" id="ag-avatar-remove" data-action="remove-avatar">🗑️ Quitar foto</button>
          <input type="file" id="avatar-input" accept="image/*" class="hidden" />
        </div>
      </div>
      <span class="help">Si no subes foto, se usa el emoji.</span></div>
    <div class="form-group"><label>Emoji (si no hay foto)</label><div class="emoji-pick">
      ${[...new Set([a.emoji, ...AGENT_EMOJIS])].map((e) => `<button class="emoji-opt ${e === a.emoji ? "active" : ""}" data-action="pick-emoji" data-emoji="${esc(e)}">${esc(e)}</button>`).join("")}
    </div></div>
    <div class="form-group"><label>Color</label><div class="swatches">
      ${[...new Set([a.color, ...AGENT_COLORS])].map((c) => `<button class="swatch ${c === a.color ? "active" : ""}" style="background:${esc(c)}" data-action="pick-color" data-color="${esc(c)}"></button>`).join("")}
    </div></div>
    <div class="form-group"><label>Postura / enfoque</label><input id="ag-stance" class="text-input" maxlength="120" value="${esc(a.stance || "")}" /></div>
    <div class="form-group"><label>Personalidad</label><textarea id="ag-personality" class="textarea-input" rows="5" maxlength="900">${esc(a.personality || "")}</textarea>
      <span class="help">Describe a un personaje adulto.</span></div>
    <div class="form-group"><label>🎚️ Nivel de cinismo: <span id="ag-cynicism-val">${Math.min(100, Math.max(0, Number.isFinite(a.cynicism) ? a.cynicism : 50))}</span>/100</label>
      <input id="ag-cynicism" class="range-input" type="range" min="0" max="100" step="1" value="${Math.min(100, Math.max(0, Number.isFinite(a.cynicism) ? a.cynicism : 50))}" oninput="document.getElementById('ag-cynicism-val').textContent=this.value" />
      <span class="help">0 = cálido y optimista · 50 = equilibrado · 100 = cínico al máximo, con guarda de estabilidad para que no derive.</span></div>
    ${(() => { const mem = recallAgentMemory(a.name); return `<div class="form-group"><label>🧠 Memoria viva (${mem.length} recuerdos)</label>${mem.length ? mem.map((n) => `<p class="small muted">• ${esc(n)}</p>`).join("") + `<button class="btn btn-sm" data-action="forget-memory" data-name="${esc(a.name)}">🗑️ Olvidar su memoria</button>` : '<p class="small muted">Todavía no recuerda nada. Deja correr una sala y empezará a guardar lo que aprenda.</p>'}</div>`; })()}
    <div class="modal-actions">
      <button class="btn" data-action="close-modal">Cancelar</button>
      <button class="btn btn-primary" data-action="save-agent">💾 Guardar</button>
    </div>`);
}

function saveAgentFromModal() {
  const r = room();
  const a = editingAgent;
  if (!a) return;
  const name = $("#ag-name").value.trim();
  if (!name) {
    toast("Ponle nombre al agente.", "bad");
    return;
  }
  const data = {
    name,
    title: $("#ag-title").value.trim(),
    stance: $("#ag-stance").value.trim(),
    personality: $("#ag-personality").value.trim(),
    cynicism: Math.min(100, Math.max(0, Number($("#ag-cynicism")?.value) || 0)),
    emoji: a.emoji,
    color: a.color,
    avatar: a.avatar || ""
  };
  if (a.isNew) {
    if (r.agents.length >= MAX_AGENTS) {
      toast("Máximo 6 agentes por sala.", "bad");
      return;
    }
    r.agents.push({ ...newAgentFrom(data) });
  } else {
    const target = r.agents.find((x) => x.id === a.id);
    if (target) Object.assign(target, data);
  }
  persist();
  closeModal();
  renderSheet();
  renderAgentBar();
  toast("💾 Agente guardado.", "ok");
}

/* ---------------- Utilidades ---------------- */
function switchRoom(id) {
  if (id === state.activeRoomId) return;
  stopLoop(loop.status !== "idle" || loop.busy ? "⏹ Detenido (cambiaste de sala)" : "");
  state.activeRoomId = id;
  persist();
}

function refreshAll() {
  updateHeader();
  renderAgentBar();
  rerenderMessages();
  updateControls();
  updateStatus();
}

function downloadText(filename, text, type = "text/plain") {
  const blob = new Blob([text], { type: type + ";charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 800);
}

function safeName(s) {
  return String(s || "sala").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "sala";
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, "ok");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast(okMsg, "ok"); } catch { toast("No se pudo copiar.", "bad"); }
    ta.remove();
  }
}

function saveKeysFromForm() {
  const data = saveApiKeys({
    groqText: $("#api-groq")?.value || "",
    geminiText: $("#api-gemini")?.value || "",
    openRouterKey: $("#api-openrouter")?.value || ""
  });
  saveApiPrefs({
    preferredProvider: $("#api-pref")?.value || "auto",
    openRouterModel: ($("#api-or-model")?.value || "").trim() || OPENROUTER_DEFAULT_MODEL
  });
  updateHeader();
  const n = data.groqKeys.length + data.geminiKeys.length + (data.openRouterKey ? 1 : 0);
  toast(n ? `💾 Guardadas ${n} llave${n > 1 ? "s" : ""}.` : "No se guardó ninguna llave.", n ? "ok" : "bad");
  rerenderMessages();
  return n;
}

async function runKeyTest() {
  saveKeysFromForm();
  const box = $("#test-results");
  if (countConfiguredKeys().total === 0) {
    box.innerHTML = `<div class="test-item bad">🔑 No hay llaves que probar.</div>`;
    return;
  }
  box.innerHTML = `<div class="test-item">⏳ Probando llaves…</div>`;
  const results = await testAllKeys();
  const b2 = $("#test-results");
  if (!b2) return;
  b2.innerHTML = results
    .map((r) => r.ok
      ? `<div class="test-item ok"><span>✅ ${esc(r.label)}</span><span>${esc(r.model)} · ${(r.latencyMs / 1000).toFixed(1)}s</span></div>`
      : `<div class="test-item bad"><span>❌ ${esc(r.label)}</span><span>${esc(String(r.error || "Error").slice(0, 140))}</span></div>`)
    .join("");
}

function onBackupFile(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      stopLoop("");
      const s = importBackup(String(reader.result));
      state.rooms = s.rooms;
      state.activeRoomId = s.activeRoomId;
      persist();
      toast("⬆ Respaldo importado.", "ok");
      refreshAll();
      renderSheet();
    } catch (err) {
      toast("No se pudo importar: " + err.message, "bad");
    }
  };
  reader.readAsText(file);
}

/* ---------------- PWA ---------------- */
function initPwa() {
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      if (loop.status !== "idle" || loop.busy) return;
      persist();
      window.location.reload();
    });
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => reg.update()).catch((e) => console.warn("SW:", e));
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    toast("📲 Sala IA instalada.", "ok");
  });
}

async function handleInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    try { await deferredInstallPrompt.userChoice; } catch {}
    deferredInstallPrompt = null;
  } else {
    openModal(`<h2>📲 Instalar Sala IA</h2>
      <p>En <b>Chrome</b> toca <b>⋮</b> y luego <b>Instalar app</b> o <b>Agregar a pantalla principal</b>.</p>
      <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">Entendido</button></div>`);
  }
}

/* ---------------- Eventos ---------------- */
document.addEventListener("click", (e) => {
  const raw = e.target;
  const el = raw && raw.nodeType === 1 ? raw : raw && raw.parentElement;
  const btn = el && typeof el.closest === "function" ? el.closest("[data-action]") : null;
  if (!btn) return;
  const a = btn.dataset.action;
  const r = room();
  switch (a) {
    case "close-modal": closeModal(); break;
    case "forget-memory": {
      if (!confirm("¿Borrar la memoria viva de " + (btn.dataset.name || "este agente") + "?")) break;
      forgetAgentMemory(btn.dataset.name);
      toast("🧠 Memoria borrada.");
      closeModal();
      break;
    }
    case "open-recolector": {
      const arch = archivoListar();
      openModal(`<h3>🕷️ Recolector web libre</h3>
        <div class="form-group"><label>URL de la página</label><input id="rec-url" class="text-input" placeholder="https://…" /></div>
        <div class="form-group"><label>Etiquetas (separadas por coma)</label><input id="rec-tags" class="text-input" placeholder="negocio, ideas" /></div>
        <div class="form-group"><label>📸 O manda una captura / archivo</label><input id="rec-file" type="file" accept="image/*,.txt,.md,.js,.html,.css,.json,.csv" class="text-input" />
        <span class="help">Captura de un programa, publicación o video: el agente la ve y te dice cómo está hecho. Archivo de texto/código: se compacta y analiza igual.</span></div>
        <p class="small muted">Archivo local: ${arch.length} recolecta(s) guardada(s). Los agentes lo consultan antes de gastar tokens.</p>
        ${arch.slice(0, 5).map((e) => `<p class="small muted">🗄️ ${esc(e.title || e.url)} · ${(e.tags || []).join(", ")}</p>`).join("")}
        <div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button>
        <button class="btn btn-primary" data-action="run-recolector">🕷️ Recolectar y analizar</button></div>`);
      break;
    }
    case "run-recolector": {
      const file = $("#rec-file")?.files?.[0];
      if (file) {
        closeModal(); closeSheet();
        const r2 = room();
        if (/^image\//.test(file.type)) {
          compressImage(file).then((img) => {
            r2.messages.push({ id: uid("m"), role: "user", name: "Alfredo", emoji: "🧑", image: img, text: "🕷️ RECOLECTOR — Analiza esta captura como EL ANALISTA: qué se ve, qué programa/idea es, CÓMO está hecho paso a paso, qué puedo aprender y aplicar en Sala IA, y riesgos. Máximo 300 palabras.", at: Date.now() });
            persist(); refreshAll(); toast("📸 Captura lista. Toca ▶ Iniciar y el agente la analiza.");
          });
        } else {
          file.text().then((txt) => {
            const compacto = compactarTexto(txt, 1500);
            archivoGuardar({ url: file.name, title: file.name, tags: ["archivo"], text: compacto.slice(0, 4000) });
            r2.messages.push({ id: uid("m"), role: "user", name: "Alfredo", emoji: "🧑", text: "🕷️ RECOLECTOR — Analiza este archivo (" + file.name + ") como EL ANALISTA: 1) Idea central, 2) Cómo funciona, 3) 5 puntos accionables, 4) Riesgos. Máximo 300 palabras.\n\n" + compacto, at: Date.now() });
            persist(); refreshAll(); toast("📄 Archivo compactado. Toca ▶ Iniciar.");
          });
        }
        break;
      }
      const url = ($("#rec-url")?.value || "").trim();
      const tags = ($("#rec-tags")?.value || "").split(",").map((t) => t.trim()).filter(Boolean);
      if (!/^https?:\/\//i.test(url)) { toast("Pega una URL válida.", "bad"); break; }
      closeModal(); closeSheet();
      toast("🕷️ Recolectando " + url.slice(0, 50) + "…");
      recolectarUrl(url).then((res) => {
        if (!res.ok) { toast("⚠️ " + (res.error || "No se pudo recolectar"), "bad"); return; }
        const compacto = compactarTexto(res.text, 1500);
        archivoGuardar({ url, title: res.title || url, tags, text: compacto.slice(0, 4000) });
        const r2 = room();
        const msg = { id: uid("m"), role: "user", name: "Alfredo", emoji: "🧑", text: "🕷️ RECOLECTOR (" + (res.tipo || "pagina") + ") — Analiza esto como EL ANALISTA (un solo agente): 1) Idea central, 2) Cómo funciona / cómo está hecho, 3) 5 puntos accionables, 4) Oportunidad oculta, 5) Riesgos. Máximo 300 palabras. Fuente: " + url + "\n\n" + compacto, at: Date.now() };
        if (res.image) msg.image = res.image;
        r2.messages.push(msg);
        persist(); refreshAll();
        toast("✅ Recolectado y compactado (" + compacto.split(" ").length + " palabras). Toca ▶ Iniciar y un agente lo analiza.");
      }).catch((e) => toast("⚠️ " + (e.message || e), "bad"));
      break;
    }
    case "self-eval": {
      const rooms = state.rooms || [];
      const agents = rooms.flatMap((r) => r.agents || []);
      const dels = rooms.reduce((n, r) => n + (r.deliverables || []).length, 0);
      const msgs = rooms.reduce((n, r) => n + (r.messages || []).length, 0);
      const mem = agentMemoryStats();
      const keys = countConfiguredKeys();
      const flojo = [];
      if (!keys.total) flojo.push("Sin llaves: los agentes no pueden contestar de verdad.");
      if (!mem.length) flojo.push("Memoria viva vacía: deja correr una sala y los agentes empezarán a recordar.");
      if (!(state.caminos || []).length) flojo.push("Ningún Camino corrido todavía.");
      if (!dels) flojo.push("Cero entregables: el Taller aún no deja parches completos.");
      openModal(`<h3>🪞 Autoevaluación — Sala IA v4.9.23</h3>
        <p class="small">🏠 Salas: <b>${rooms.length}</b> · 💬 Mensajes: <b>${msgs}</b> · 🤖 Agentes: <b>${agents.length}</b></p>
        <p class="small">🧠 Memoria viva: <b>${mem.length} agentes</b> con <b>${mem.reduce((n, x) => n + x.notes, 0)} recuerdos</b>${mem.length ? " (" + mem.map((x) => esc(x.name) + ": " + x.notes).join(", ") + ")" : ""}</p>
        <p class="small">📦 Entregables: <b>${dels}</b> · 🧭 Caminos: <b>${(state.caminos || []).length}</b> · 🌱 Semillas: <b>${(state.seeds || []).length}</b> · 🔑 Llaves: <b>${keys.total}</b></p>
        <p class="small"><b>Qué sigue flojo:</b></p>
        ${flojo.length ? flojo.map((f) => `<p class="small muted">• ${esc(f)}</p>`).join("") : '<p class="small muted">Nada grave: la casa está completa y trabajando. Siguiente nivel: merge a la principal.</p>'}
        <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">Entendido</button></div>`);
      break;
    }
    case "close-sheet": closeSheet(); break;
    case "open-home": openSheet("home"); break;
    case "open-create": openSheet("create"); break;
    case "open-library": openSheet("library", btn.dataset.tab || "salas"); break;
    case "open-general": openSheet("general", btn.dataset.tab || "apis"); break;
    case "open-room-settings": openSheet("room-settings", btn.dataset.tab || "sala"); break;
    case "open-room-menu": openSheet("room-menu"); break;
    case "create-preset": {
      createDraft.topic = $("#create-topic")?.value || createDraft.topic;
      createDraft.preset = btn.dataset.preset || "blanco";
      renderSheet();
      break;
    }
    case "create-room-flow": {
      stopLoop(loop.status !== "idle" || loop.busy ? "⏹ Detenido (abriste otra sala)" : "");
      createDraft.topic = ($("#create-topic")?.value || "").trim().slice(0, 300);
      const nr = createRoomFromPreset(createDraft.preset || "blanco");
      const same = state.rooms.filter((x) => x.presetId === nr.presetId).length;
      if (same) nr.name = `${nr.name} ${same + 1}`;
      nr.topic = createDraft.topic;
      state.rooms.push(nr);
      state.activeRoomId = nr.id;
      createDraft.topic = "";
      persist();
      closeSheet();
      refreshAll();
      toast(`✨ Nueva sala: ${nr.name}. Toca ▶ Iniciar cuando quieras.`, "ok");
      break;
    }
    case "create-ensayo": openEnsayo("new"); break;
    case "create-camino": openCamino("new"); break;
    case "open-settings": {
      const tab = btn.dataset.tab || "sala";
      if (tab === "llaves" || tab === "mas" || tab === "apis") openSheet("general", "apis");
      else openSheet("room-settings", tab);
      break;
    }
    case "open-pizarra": openSheet("pizarra", btn.dataset.tab || "pizarra"); break;
    case "open-rooms": openSheet("library", "salas"); break;
    case "open-ensayo": openEnsayo("new"); break;
    case "open-camino": openCamino("new"); break;
    case "camino-start": startCamino(); break;
    case "camino-stop": if (caminoAbort) { caminoAbort.abort(); toast("⏹ Deteniendo el camino…"); } break;
    case "camino-new": caminoCurrentId = null; caminoView = "new"; renderSheet(); break;
    case "camino-open": caminoCurrentId = btn.dataset.id; caminoView = "detail"; if (sheetKind !== "camino") openSheet("camino"); else renderSheet(); break;
    case "camino-draft-add": { captureCaminoDrafts(); caminoDraft.factors.push({ name: "Factor nuevo", weight: 1, chance: 0.5, source: "tuyo" }); renderSheet(); const d = document.querySelector(".cam-draft-factors"); if (d) d.open = true; break; }
    case "camino-add-factor": { const c = getCamino(state, btn.dataset.id); if (!c || caminoBusy) break; const fs = readCaminoFactorInputs("saved"); if (fs) c.factors = fs; c.factors.push({ name: "Factor nuevo", weight: 1, chance: 0.5, source: "tuyo" }); persist(); renderSheet(); break; }
    case "camino-save-factors": saveCaminoFactors(btn.dataset.id); break;
    case "camino-extras-calc": saveCaminoExtras(btn.dataset.id); break;
    case "camino-kit": makeCaminoKit(btn.dataset.id); break;
    case "camino-kit-copy": {
      const c = getCamino(state, btn.dataset.id);
      if (!c) break;
      const piece = btn.dataset.piece || "all";
      const txt = camKitCopyText(c, btn.dataset.step || "", piece, btn.dataset.k || "0");
      if (txt) copyText(txt, piece === "code" ? "📋 Código copiado." : piece === "prompt" ? "📋 Prompt copiado." : "📋 Todo copiado.");
      break;
    }
    case "camino-copy": { const c = getCamino(state, btn.dataset.id); if (c) copyText(caminoToText(c), "📋 Camino copiado."); break; }
    case "camino-share": { const c = getCamino(state, btn.dataset.id); if (!c) break; const txt = caminoToText(c); shareText("🧭 El Camino — Sala IA", txt).then((ok) => { if (!ok) copyText(txt, "📋 Tu cel no deja compartir directo; se copió."); }); break; }
    case "camino-del": { const c = getCamino(state, btn.dataset.id); if (!c || (caminoBusy && caminoRunningId === c.id)) break; if (!confirm("¿Borrar este camino?")) break; state.caminos = ensureCaminos(state).filter((x) => x.id !== c.id); if (caminoCurrentId === c.id) { caminoCurrentId = null; caminoView = "library"; } persist(); if (sheetKind === "library") renderSheet(); else openSheet("library", "caminos"); toast("🗑️ Camino borrado."); break; }
    case "ensayo-start": startEnsayo(); break;
    case "ensayo-reply": replyEnsayo(); break;
    case "ensayo-finish": finishEnsayo(); break;
    case "ensayo-new": ensayoCurrentId = null; ensayoView = "new"; ensayoDraft = ""; ensayoReplyDraft = ""; renderSheet(); break;
    case "ensayo-open": ensayoCurrentId = btn.dataset.id; ensayoView = "detail"; if (sheetKind !== "ensayo") openSheet("ensayo"); else renderSheet(); break;
    case "ensayo-example": {
      const ta = $("#ensayo-plan");
      if (ta) { ta.value = btn.dataset.text || ""; ensayoDraft = ta.value; ta.focus(); }
      break;
    }
    case "ensayo-copy": {
      const e = getEnsayo(state, btn.dataset.id);
      if (!e) break;
      const piece = btn.dataset.piece;
      if (piece === "mejor") copyText(e.mejorForma || "", "📋 Mejor forma copiada.");
      else if (piece === "obj") copyText((e.objeciones || []).map((o) => "• " + o).join("\n"), "📋 Copiado.");
      else copyText(ensayoToText(e), "📋 Ensayo copiado.");
      break;
    }
    case "ensayo-share": {
      const e = getEnsayo(state, btn.dataset.id);
      if (!e) break;
      const txt = btn.dataset.piece === "mejor" ? (e.mejorForma || "") : ensayoToText(e);
      shareText("🎭 El Ensayo — Sala IA", txt)
        .then((ok) => { if (!ok) copyText(txt, "📋 Tu cel no deja compartir directo; se copió."); });
      break;
    }
    case "ensayo-del": {
      const e = getEnsayo(state, btn.dataset.id);
      if (!e || ensayoBusy) break;
      if (!confirm("¿Borrar este ensayo?")) break;
      state.ensayos = ensureEnsayos(state).filter((x) => x.id !== e.id);
      if (ensayoCurrentId === e.id) { ensayoCurrentId = null; ensayoView = "library"; }
      persist();
      renderSheet();
      toast("🗑️ Ensayo borrado.");
      break;
    }
    case "open-evo": openSheet("evo", ["estado", "memoria", "exper", "rend"].includes(sheetTab) ? sheetTab : "estado"); break;
    case "evo-apply": { const p = applyProposal(btn.dataset.id, r); persist(); renderSheet(); toast(p ? "✅ Evolución aplicada (se guardó versión)." : "Ya no está pendiente."); break; }
    case "evo-discard": discardProposal(btn.dataset.id); renderSheet(); break;
    case "evo-propose": { const t = prompt("Escribe la evolución a proponer (ej. cambiar orden de turnos):"); if (t && t.trim()) { addProposal(t.trim(), "Alfredo", r.id); renderSheet(); } break; }
    case "evo-snapshot": { const v = saveVersion(r, "Versión guardada por ti"); renderSheet(); toast("📸 Versión v" + v.n + " guardada."); break; }
    case "evo-revert": { const v = revertToVersion(btn.dataset.id, state.rooms); persist(); refreshAll(); renderSheet(); toast(v ? "↩️ Revertido a v" + v.n + " (se guardó copia previa)." : "No se encontró esa versión.", v ? "ok" : "bad"); break; }
    case "sheet-tab": sheetTab = btn.dataset.tab; renderSheet(); break;
    case "install-pwa": handleInstall(); break;
    case "pick-topic": {
      const inp = $("#topic-input");
      inp.value = btn.dataset.topic;
      r.topic = inp.value;
      persist();
      if (!r.messages.length && !loop.thinking) rerenderMessages();
      break;
    }
    case "seed-create": runSeedExtraction(r, { force: true, silent: false }); break;
    case "seed-plant": {
      const s = getSeedById(state, btn.dataset.id);
      if (s) plantSeed(s, false);
      break;
    }
    case "plant-here": {
      const s = getSeedById(state, btn.dataset.id);
      if (s) plantSeed(s, true);
      break;
    }
    case "seed-copy": {
      const s = getSeedById(state, btn.dataset.id);
      if (s) copyText(seedToText(s), "📋 Semilla v" + (s.version || 1) + " copiada.");
      break;
    }
    case "seed-share": {
      const s = getSeedById(state, btn.dataset.id);
      if (s) {
        const txt = seedToText(s);
        shareText("🌱 Semilla v" + (s.version || 1) + " — " + (s.topic || "Sala IA"), txt)
          .then((ok) => { if (!ok) copyText(txt, "📋 Tu cel no deja compartir directo; semilla copiada."); });
      }
      break;
    }
    case "seed-del": {
      const s = getSeedById(state, btn.dataset.id);
      if (!s) break;
      if (!confirm("¿Borrar la Semilla v" + (s.version || 1) + " de \"" + (s.topic || "esta sala") + "\"?")) break;
      state.seeds = ensureSeeds(state).filter((x) => x.id !== s.id);
      if (seedCompare && (seedCompare.aId === s.id || seedCompare.bId === s.id)) seedCompare = null;
      persist();
      renderSheet();
      toast("🗑️ Semilla borrada.");
      break;
    }
    case "seed-toggle-chain": {
      const cid = btn.dataset.chain;
      seedOpenChain = seedOpenChain === cid ? null : cid;
      renderSheet();
      break;
    }
    case "seed-cmp-open": {
      const cid = btn.dataset.chain;
      const vers = getChainVersions(state, cid);
      if (vers.length >= 2) {
        seedCompare = { chainId: cid, aId: vers[vers.length - 2].id, bId: vers[vers.length - 1].id };
        renderSheet();
      }
      break;
    }
    case "seed-cmp-close": seedCompare = null; renderSheet(); break;
    case "set-mode": r.mode = btn.dataset.mode; persist(); renderSheet(); break;
    case "set-delay": r.delay = Number(btn.dataset.val) || 3; persist(); renderSheet(); break;
    case "set-length": r.length = btn.dataset.val; persist(); renderSheet(); break;
    case "set-order": r.order = btn.dataset.val === "dynamic" ? "dynamic" : "round"; persist(); renderSheet(); break;
    case "toggle-tools": setToolsEnabled(!toolsEnabled()); renderSheet(); toast(toolsEnabled() ? "🛠️ Herramientas activadas" : "Herramientas apagadas"); break;
    case "start": if (loop.status === "paused") resumeLoop(); else startLoop(); break;
    case "pause-resume": if (loop.status === "running") pauseLoop(); else if (loop.status === "paused") resumeLoop(); break;
    case "stop": stopLoop(); break;
    case "step": stepOnce(); break;
    case "clear": clearConversation(); break;
    case "intervene": doIntervene(); break;
    case "pick-image": $("#image-input").click(); break;
    case "remove-image": pendingImage = null; renderAttachPreview(); break;
    case "view-gallery": {
      const strip = btn.closest(".img-strip");
      const imgs = strip ? [...strip.querySelectorAll("img")] : [btn];
      const opened = openViewerSafe(imgs.map((im) => ({ src: im.dataset.full || im.src, alt: im.alt, width: im.naturalWidth, height: im.naturalHeight })), imgs.indexOf(btn));
      if (!opened) {
        $("#lightbox-img").src = btn.dataset.full || btn.src;
        $("#lightbox-img").referrerPolicy = "no-referrer";
        $("#lightbox").classList.remove("hidden");
      }
      break;
    }
    case "view-image": {
      const opened = openViewerSafe([{ src: btn.src, alt: btn.alt, width: btn.naturalWidth, height: btn.naturalHeight }], 0);
      if (!opened) {
        $("#lightbox-img").src = btn.src;
        $("#lightbox").classList.remove("hidden");
      }
      break;
    }
    case "share-conv": {
      const text = roomToText(r, false);
      shareText("Sala IA — " + r.name, text).then((ok) => { if (!ok) copyText(text, "📋 Tu cel no deja compartir directo; conversación copiada."); });
      break;
    }
    case "share-backup": {
      const json = exportBackup(state);
      const name = "sala-ia-respaldo-" + new Date().toISOString().slice(0, 10) + ".json";
      shareFile(name, json, "application/json").then((ok) => { if (!ok) downloadText(name, json, "application/json"); });
      break;
    }
    case "jump-msg": {
      const rid = btn.dataset.room;
      if (rid && rid !== state.activeRoomId && state.rooms.some((x) => x.id === rid)) switchRoom(rid);
      closeSheet();
      refreshAll();
      const mid = btn.dataset.mid;
      const el = mid ? document.querySelector('[data-mid="' + CSS.escape(mid) + '"]') : null;
      if (el) {
        stickToBottom = false;
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.classList.add("msg-flash");
        setTimeout(() => el.classList.remove("msg-flash"), 2200);
      }
      break;
    }
    case "close-lightbox": $("#lightbox").classList.add("hidden"); break;
    case "jump-bottom": stickToBottom = true; scrollToBottom(); break;
    case "give-word": {
      const ag = r.agents.find((x) => x.id === btn.dataset.id);
      if (!ag) break;
      if (ag.muted) { toast(`${ag.name} está silenciado.`); break; }
      loop.forcedNext = ag.id;
      renderAgentBar();
      toast(`👆 ${ag.name} habla en el siguiente turno.`);
      if (loop.status === "running" && !loop.busy) {
        clearTimer();
        loop.runId++;
        tick(loop.runId);
      }
      break;
    }
    case "new-room": {
      stopLoop(loop.status !== "idle" || loop.busy ? "⏹ Detenido (abriste otra sala)" : "");
      const nr = createRoomFromPreset(btn.dataset.preset);
      const same = state.rooms.filter((x) => x.presetId === nr.presetId).length;
      if (same) nr.name = `${nr.name} ${same + 1}`;
      state.rooms.push(nr);
      state.activeRoomId = nr.id;
      persist();
      closeSheet();
      refreshAll();
      toast(`✨ Nueva sala: ${nr.name}`, "ok");
      break;
    }
    case "open-room": switchRoom(btn.dataset.id); closeSheet(); refreshAll(); break;
    case "dup-room": {
      const src = state.rooms.find((x) => x.id === btn.dataset.id);
      if (!src) break;
      const copy = JSON.parse(JSON.stringify(src));
      copy.id = uid("sala");
      copy.name = src.name + " (copia)";
      copy.createdAt = copy.updatedAt = Date.now();
      state.rooms.push(copy);
      persist();
      renderSheet();
      break;
    }
    case "delete-room": {
      const src = state.rooms.find((x) => x.id === btn.dataset.id);
      if (!src) break;
      if (!confirm(`¿Borrar la sala “${src.name}”?`)) break;
      if (src.id === state.activeRoomId) stopLoop("");
      state.rooms = state.rooms.filter((x) => x.id !== src.id);
      if (!state.rooms.length) state.rooms.push(createRoomFromPreset("blanco"));
      if (!state.rooms.some((x) => x.id === state.activeRoomId)) state.activeRoomId = state.rooms[0].id;
      persist();
      refreshAll();
      renderSheet();
      break;
    }
    case "rename-room": {
      const name = prompt("Nuevo nombre de la sala:", r.name);
      if (name && name.trim()) {
        r.name = name.trim().slice(0, 40);
        persist();
        updateHeader();
        renderSheet();
      }
      break;
    }
    case "add-agent":
      if (r.agents.length >= MAX_AGENTS) { toast("Máximo 6 agentes por sala.", "bad"); break; }
      openAgentEditor(null);
      break;
    case "edit-agent": {
      const ag = r.agents.find((x) => x.id === btn.dataset.id);
      if (ag) openAgentEditor(ag);
      break;
    }
    case "delete-agent": {
      const ag = r.agents.find((x) => x.id === btn.dataset.id);
      if (!ag) break;
      if (r.agents.length <= 1) { toast("La sala necesita al menos 1 agente.", "bad"); break; }
      if (!confirm(`¿Borrar a ${ag.name}?`)) break;
      r.agents = r.agents.filter((x) => x.id !== ag.id);
      persist();
      renderSheet();
      renderAgentBar();
      break;
    }
    case "toggle-mute": {
      const ag = r.agents.find((x) => x.id === btn.dataset.id);
      if (!ag) break;
      if (!ag.muted && activeAgents(r).length <= 1) { toast("Debe quedar al menos 1 agente activo.", "bad"); break; }
      ag.muted = !ag.muted;
      persist();
      renderSheet();
      renderAgentBar();
      break;
    }
    case "pick-avatar": { const inp = $("#avatar-input"); if (inp) inp.click(); break; }
    case "remove-avatar":
      if (editingAgent) editingAgent.avatar = "";
      refreshAvatarPreview();
      break;
    case "pick-emoji":
      if (editingAgent) editingAgent.emoji = btn.dataset.emoji;
      document.querySelectorAll(".emoji-opt").forEach((x) => x.classList.toggle("active", x === btn));
      break;
    case "pick-color":
      if (editingAgent) editingAgent.color = btn.dataset.color;
      document.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("active", x === btn));
      break;
    case "save-agent": saveAgentFromModal(); break;
    case "copy-conv": copyText(roomToText(r, false), "📋 Conversación copiada."); break;
    case "export-md": downloadText(`sala-ia-${safeName(r.name)}.md`, roomToText(r, true), "text/markdown"); break;
    case "export-txt": downloadText(`sala-ia-${safeName(r.name)}.txt`, roomToText(r, false)); break;
    case "add-task": {
      const inp = $("#task-input");
      const val = (inp?.value || "").trim();
      if (!val) { toast("✍️ Escribe la tarea primero."); inp?.focus(); break; }
      const added = addTasksFromText(r, val, "Alfredo");
      if (inp) inp.value = "";
      persist();
      taskAddedNote(r, added);
      renderSheet();
      updatePizarraBadge();
      break;
    }
    case "toggle-task": {
      const t = (r.tasks || []).find((x) => x.id === btn.dataset.id);
      if (t) {
        t.status = t.status === "done" ? "pending" : "done";
        if (t.status === "done") t.doneBy = "Alfredo"; else delete t.doneBy;
        persist(); renderSheet(); updatePizarraBadge();
      }
      break;
    }
    case "delete-task": {
      r.tasks = (r.tasks || []).filter((x) => x.id !== btn.dataset.id);
      persist(); renderSheet(); updatePizarraBadge();
      break;
    }
    case "go-autonomous":
      r.mode = "autonomous"; persist(); closeSheet(); refreshAll();
      toast("🤖 Modo Autónomo activado. Toca ▶ Iniciar.");
      break;
    case "copy-deliv": {
      const d = state.rooms.flatMap((x) => x.deliverables || []).find((x) => x.id === btn.dataset.id);
      if (d) copyText(d.content, "📋 Entregable copiado.");
      break;
    }
    case "dl-deliv": {
      const d = state.rooms.flatMap((x) => x.deliverables || []).find((x) => x.id === btn.dataset.id);
      if (!d) break;
      const base = safeName(d.title) || "entregable";
      if (btn.dataset.fmt === "html") {
        const isHtml = /<html[\s>]|<!doctype/i.test(d.content);
        const html = isHtml ? d.content : `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(d.title)}</title><style>body{font-family:system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.55}pre{white-space:pre-wrap}</style></head><body><h1>${esc(d.title)}</h1><pre>${esc(d.content)}</pre></body></html>`;
        downloadText(`${base}.html`, html, "text/html");
      } else {
        downloadText(`${base}.md`, `# ${d.title}\n\n${d.content}\n`, "text/markdown");
      }
      break;
    }
    case "copy-pizarra": copyText(pizarraSummaryText(r), "📋 Resumen de la pizarra copiado."); break;
    case "clear-pizarra":
      if (!pizarraCount(r) && !(r.tasks || []).length) break;
      if (!confirm("¿Vaciar notas, votos y entregables? Tus tareas se quedan.")) break;
      r.board = [];
      r.votes = [];
      r.deliverables = [];
      persist();
      updatePizarraBadge();
      renderSheet();
      break;
    case "save-keys": saveKeysFromForm(); break;
    case "test-keys": runKeyTest(); break;
    case "backup-export": downloadText(`sala-ia-respaldo-${new Date().toISOString().slice(0, 10)}.json`, exportBackup(state), "application/json"); break;
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#lightbox").classList.contains("hidden")) { $("#lightbox").classList.add("hidden"); return; }
  if (!$("#modal").classList.contains("hidden")) { closeModal(); return; }
  if (sheetKind) closeSheet();
});

window.addEventListener("pagehide", () => persist());

function openViewerSafe(items, index) {
  try { return openViewer(items, index); } catch { return false; }
}

initDock();
initPwa();
refreshAll();
// v4.3: al abrir, recupera desde IndexedDB fotos que localStorage haya borrado
(async () => {
  try {
    await backupImagesToIdb(state);
    const n = await restoreImagesFromIdb(state);
    if (n) { renderAgentBar(); rerenderMessages(); }
    pruneIdbImages(state);
  } catch {}
})();
