// Sala IA — Interfaz y control del ciclo continuo de conversación.
import {
  loadApiKeys, saveApiKeys, countConfiguredKeys, testAllKeys, loadApiPrefs, saveApiPrefs, OPENROUTER_DEFAULT_MODEL
} from "./api.js";
import {
  loadState, saveState, getActiveRoom, createRoomFromPreset, newAgentFrom, trimRoom,
  exportBackup, importBackup, roomToText, uid, MAX_AGENTS
} from "./store.js";
import { ROOM_PRESETS, MODES, LENGTHS, DELAYS, STARTER_TOPICS, AGENT_COLORS, AGENT_EMOJIS } from "./templates.js";
import { activeAgents, pickNextSpeaker, runAgentTurn } from "./engine.js";

const state = loadState();
let currentView = "sala";
let deferredInstallPrompt = null;
let setupCompact = false;

// Estado del ciclo
const loop = {
  status: "idle", // idle | running | paused
  busy: false,
  abort: null,
  timer: null,
  runId: 0,
  forcedNext: null,
  stepOnly: false,
  thinking: null, // agente pensando
  statusText: "",
  errorStreak: 0
};
let stickToBottom = true;
let unseenNew = 0;

const $ = (sel, root = document) => root.querySelector(sel);
const room = () => getActiveRoom(state);
const persist = () => saveState(state);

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
  setTimeout(() => el.remove(), 3600);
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
  m.innerHTML = html;
  m.classList.remove("hidden");
  $("#modal-backdrop").classList.remove("hidden");
}
function closeModal() {
  $("#modal").classList.add("hidden");
  $("#modal-backdrop").classList.add("hidden");
}

/* ---------------- Navegación ---------------- */
function showView(v) {
  currentView = v;
  document.querySelectorAll(".view").forEach((el) => el.classList.toggle("hidden", el.dataset.view !== v));
  document.querySelectorAll(".bnav").forEach((b) => b.classList.toggle("active", b.dataset.nav === v));
  const iv = $("#intervene");
  if (iv) iv.classList.toggle("hidden", v !== "sala");
  renderView(v);
  if (v === "sala") {
    stickToBottom = true;
    scrollToBottom(true);
  } else {
    window.scrollTo({ top: 0 });
  }
}

function renderView(v) {
  if (v === "sala") renderSala();
  if (v === "agentes") renderAgentes();
  if (v === "historial") renderHistorial();
  if (v === "ajustes") renderAjustes();
  updateHeader();
}

function updateHeader() {
  const r = room();
  $("#room-switch").textContent = `${r.emoji || "💬"} ${r.name} ▾`;
  $("#api-dot").classList.toggle("ok", countConfiguredKeys().total > 0);
}

/* ---------------- SALA ---------------- */
function renderSala() {
  const r = room();
  const v = $("#view-sala");
  const keys = countConfiguredKeys();
  v.innerHTML = `
    ${keys.total === 0 ? `<div class="notice">🔑 Todavía no tienes llaves. Ve a <b>⚙️ Ajustes</b> y pega tus llaves gratis de Groq o Gemini. <button class="btn btn-sm" data-action="go-settings">Ir a Ajustes</button></div>` : ""}
    <div class="setup ${setupCompact ? "compact" : ""}" id="setup">
      <div class="topic-row">
        <input id="topic-input" class="topic-input" type="text" maxlength="300" placeholder="Tema para debatir o platicar…" value="${esc(r.topic)}" />
        <button class="setup-toggle" data-action="toggle-setup" title="Mostrar/ocultar opciones">${setupCompact ? "▾" : "▴"}</button>
      </div>
      <div class="setup-extra">
        <div class="chips" id="topic-chips">
          ${STARTER_TOPICS.map((t) => `<button class="chip" data-action="pick-topic" data-topic="${esc(t)}">${esc(t)}</button>`).join("")}
        </div>
        <div class="chips" id="mode-chips">
          ${Object.entries(MODES).map(([k, m]) => `<button class="chip ${r.mode === k ? "active" : ""}" data-action="set-mode" data-mode="${k}">${m.label}</button>`).join("")}
        </div>
        <div class="opt-grid">
          <div class="opt"><label for="opt-delay">⏱️ Pausa entre turnos</label>
            <select id="opt-delay" class="select-input" data-change="delay">
              ${DELAYS.map((d) => `<option value="${d}" ${r.delay === d ? "selected" : ""}>${d} segundos</option>`).join("")}
            </select></div>
          <div class="opt"><label for="opt-length">📏 Largo de respuestas</label>
            <select id="opt-length" class="select-input" data-change="length">
              ${Object.entries(LENGTHS).map(([k, l]) => `<option value="${k}" ${r.length === k ? "selected" : ""}>${l.label}</option>`).join("")}
            </select></div>
          <div class="opt"><label for="opt-order">🔁 Orden de turnos</label>
            <select id="opt-order" class="select-input" data-change="order">
              <option value="round" ${r.order === "round" ? "selected" : ""}>Por turnos</option>
              <option value="dynamic" ${r.order === "dynamic" ? "selected" : ""}>Dinámico</option>
            </select></div>
          <div class="opt"><label>🧑‍🤝‍🧑 Agentes activos</label>
            <button class="btn btn-full" data-action="go-agentes">${activeAgents(r).length} de ${r.agents.length} · Editar</button></div>
        </div>
      </div>
      <div>
        <div class="agent-strip" id="agent-strip">${agentStripHtml(r)}</div>
        <div class="strip-hint">👆 Toca un agente para darle la palabra en el siguiente turno</div>
      </div>
      <div class="top-tools">
        <button class="btn btn-sm btn-ghost" data-action="clear">🧹 Limpiar</button>
        <button class="btn btn-sm btn-ghost" data-action="copy-conv">📋 Copiar</button>
        <button class="btn btn-sm btn-ghost" data-action="export-md">⬇ .md</button>
        <button class="btn btn-sm btn-ghost" data-action="export-txt">⬇ .txt</button>
      </div>
    </div>
    <div class="status" id="status-bar">
      <span class="state"><span class="dot-live" id="status-dot"></span><span class="txt" id="status-text"></span></span>
      <span id="status-turns"></span>
    </div>
    <div class="messages" id="messages">${messagesHtml(r)}</div>
    <button class="new-msgs-btn hidden" id="new-msgs" data-action="jump-bottom">↓ Nuevos mensajes</button>
  `;
  ensureInterveneBar();
  updateControls();
  updateStatus();
}

function ensureInterveneBar() {
  if ($("#intervene")) {
    $("#intervene").classList.toggle("hidden", currentView !== "sala");
    return;
  }
  const bar = document.createElement("div");
  bar.id = "intervene";
  bar.className = "intervene" + (currentView !== "sala" ? " hidden" : "");
  bar.innerHTML = `
    <div class="dock-controls" id="dock-controls">
      <button class="btn btn-primary dock-btn" data-action="start" id="btn-start">▶ Iniciar</button>
      <button class="btn btn-warn dock-btn" data-action="pause-resume" id="btn-pause">⏸ Pausar</button>
      <button class="btn btn-danger dock-btn" data-action="stop" id="btn-stop">⏹ Detener</button>
      <button class="btn dock-btn" data-action="step" id="btn-step" title="Un turno">⏭<span class="step-word"> Turno</span></button>
    </div>
    <div class="intervene-inner">
      <textarea id="intervene-text" rows="1" maxlength="600" placeholder="🎤 Meter cuchara: escribe algo…"></textarea>
      <button class="send" data-action="intervene" title="Meter cuchara">🎤</button>
    </div>`;
  document.body.appendChild(bar);
  // Mide el alto real del dock (controles + caja de texto) para que el último mensaje nunca quede tapado
  const syncDock = () => {
    const h = bar.classList.contains("hidden") ? 0 : bar.offsetHeight;
    document.documentElement.style.setProperty("--dock-h", h + "px");
  };
  if (window.ResizeObserver) new ResizeObserver(syncDock).observe(bar);
  window.addEventListener("resize", syncDock);
  syncDock();
  // Si se abre el teclado, sube el dock justo arriba del teclado
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const onVV = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb", kb > 80 ? kb + "px" : "0px");
      document.body.classList.toggle("kb-open", kb > 80);
      syncDock();
      if (kb > 80 && stickToBottom && currentView === "sala") scrollToBottom();
    };
    vv.addEventListener("resize", onVV);
    vv.addEventListener("scroll", onVV);
  }
  const ta = $("#intervene-text", bar);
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
}

function agentStripHtml(r) {
  return r.agents
    .map((a) => {
      const speaking = loop.thinking && loop.thinking.id === a.id;
      const next = loop.forcedNext === a.id;
      return `<button class="agent-chip ${a.muted ? "muted" : ""} ${speaking ? "speaking" : ""} ${next ? "next" : ""}" style="--c:${esc(a.color)}" data-action="give-word" data-id="${a.id}" title="Darle la palabra a ${esc(a.name)}">${esc(a.emoji)} ${esc(a.name)}${next ? " 👆" : ""}</button>`;
    })
    .join("");
}

function agentTitle(r, agentId) {
  const a = r.agents.find((x) => x.id === agentId);
  return a && a.title ? a.title : "";
}

function messageHtml(r, m) {
  if (m.role === "system") return `<div class="msg system">${esc(m.text)}</div>`;
  if (m.role === "user") {
    return `<div class="msg user">
      <div class="msg-head"><span class="msg-avatar">🙋</span><span class="msg-name">Alfredo</span><span class="msg-title">metió cuchara</span></div>
      <div class="msg-text">${esc(m.text)}</div></div>`;
  }
  const title = agentTitle(r, m.agentId);
  return `<div class="msg" style="--c:${esc(m.color || "#7c5cff")}">
    <div class="msg-head"><span class="msg-avatar">${esc(m.emoji || "🙂")}</span><span class="msg-name">${esc(m.name)}</span>${title ? `<span class="msg-title">${esc(title)}</span>` : ""}${m.badge ? `<span class="msg-badge">${esc(m.badge)}</span>` : ""}</div>
    <div class="msg-text">${esc(m.text)}</div></div>`;
}

function typingHtml() {
  if (!loop.thinking) return "";
  const a = loop.thinking;
  return `<div class="msg typing" id="typing" style="--c:${esc(a.color)}">
    <div class="msg-head"><span class="msg-avatar">${esc(a.emoji)}</span><span class="msg-name">✍️ ${esc(a.name)} pensando<span class="typing-dots"><span>.</span><span>.</span><span>.</span></span></span></div></div>`;
}

function messagesHtml(r) {
  if (!r.messages.length && !loop.thinking) {
    return `<div class="empty">💬 <b>La sala está lista.</b><br>Escribe un tema arriba (o toca uno de los sugeridos) y dale <b>▶ Iniciar</b>.<br>Los agentes van a platicar sin parar hasta que tú toques <b>⏹ Detener</b>.</div>` + typingHtml();
  }
  return r.messages.map((m) => messageHtml(r, m)).join("") + typingHtml();
}

function rerenderMessages() {
  if (currentView !== "sala") return;
  const box = $("#messages");
  if (!box) return;
  box.innerHTML = messagesHtml(room());
  const strip = $("#agent-strip");
  if (strip) strip.innerHTML = agentStripHtml(room());
  if (stickToBottom) scrollToBottom();
  else showNewBtn();
}

function appendMessage(m) {
  if (currentView !== "sala") return;
  const box = $("#messages");
  if (!box) return;
  const empty = box.querySelector(".empty");
  if (empty) empty.remove();
  const typing = $("#typing");
  const tmp = document.createElement("div");
  tmp.innerHTML = messageHtml(room(), m);
  const node = tmp.firstElementChild;
  if (typing) box.insertBefore(node, typing);
  else box.appendChild(node);
  if (stickToBottom) scrollToBottom();
  else {
    unseenNew++;
    showNewBtn();
  }
}

function updateTyping() {
  if (currentView !== "sala") return;
  const box = $("#messages");
  if (!box) return;
  const old = $("#typing");
  if (old) old.remove();
  if (loop.thinking) {
    const empty = box.querySelector(".empty");
    if (empty) empty.remove();
    box.insertAdjacentHTML("beforeend", typingHtml());
  } else if (!room().messages.length) {
    box.innerHTML = messagesHtml(room());
  }
  const strip = $("#agent-strip");
  if (strip) strip.innerHTML = agentStripHtml(room());
  if (stickToBottom) scrollToBottom();
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
    unseenNew = 0;
    const b = $("#new-msgs");
    if (b) b.classList.add("hidden");
  });
}

function showNewBtn() {
  const b = $("#new-msgs");
  if (b && unseenNew > 0) {
    b.textContent = `↓ ${unseenNew} nuevo${unseenNew > 1 ? "s" : ""}`;
    b.classList.remove("hidden");
  }
}

function nearBottom() {
  const doc = document.documentElement;
  return window.innerHeight + window.scrollY >= doc.scrollHeight - 140;
}

window.addEventListener("scroll", () => {
  if (currentView !== "sala") return;
  if (nearBottom()) {
    stickToBottom = true;
    unseenNew = 0;
    const b = $("#new-msgs");
    if (b) b.classList.add("hidden");
  } else {
    stickToBottom = false;
  }
}, { passive: true });

function updateControls() {
  const start = $("#btn-start");
  const pause = $("#btn-pause");
  const stop = $("#btn-stop");
  if (!start) return;
  const running = loop.status === "running";
  const paused = loop.status === "paused";
  start.disabled = running;
  start.textContent = paused ? "▶ Seguir" : "▶ Iniciar";
  if (paused) start.disabled = false;
  pause.disabled = loop.status === "idle";
  pause.textContent = paused ? "▶ Seguir" : "⏸ Pausar";
  stop.disabled = loop.status === "idle" && !loop.busy;
  const setup = $("#setup");
  if (setup && loop.status !== "idle" && !setupCompact) {
    setupCompact = true;
    setup.classList.add("compact");
    const t = setup.querySelector(".setup-toggle");
    if (t) t.textContent = "▾";
  }
}

function updateStatus() {
  if (currentView !== "sala") return;
  const dot = $("#status-dot");
  const txt = $("#status-text");
  const turns = $("#status-turns");
  if (!txt) return;
  const r = room();
  dot.className = "dot-live" + (loop.status === "running" ? " run" : loop.status === "paused" ? " pause" : "");
  let t = loop.statusText;
  if (!t) {
    if (loop.thinking) t = `✍️ ${loop.thinking.name} pensando…`;
    else if (loop.status === "running") t = "En vivo · platicando";
    else if (loop.status === "paused") t = "En pausa";
    else t = r.messages.length ? "Detenido" : "Listo para empezar";
  }
  txt.textContent = t;
  turns.textContent = `Turnos: ${r.turns}`;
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

function startLoop() {
  readTopicFromInput();
  const r = room();
  if (!r.topic) {
    toast("✍️ Primero escribe un tema para la sala.", "bad");
    const inp = $("#topic-input");
    if (inp) inp.focus();
    return;
  }
  if (activeAgents(r).length < 1) {
    toast("Necesitas al menos 1 agente activo (mejor 2 o más).", "bad");
    return;
  }
  if (countConfiguredKeys().total === 0) {
    toast("🔑 Todavía no tienes llaves. Pégalas en ⚙️ Ajustes.", "bad");
    showView("ajustes");
    return;
  }
  if (loop.status === "running") return;
  if (activeAgents(r).length < 2) toast("Ojo: solo hay 1 agente activo, va a hablar solo.");
  const wasPaused = loop.status === "paused";
  const wasBusy = loop.busy;
  loop.status = "running";
  loop.stepOnly = false;
  loop.statusText = "";
  if (!wasPaused) {
    r.messages.push({ id: uid("m"), role: "system", text: `▶ Inició la plática sobre: “${r.topic}”`, at: Date.now() });
    persist();
    appendMessage(r.messages[r.messages.length - 1]);
  }
  // Si seguía un turno en curso (pausa a medias), no invalidamos su runId: al terminar agenda el siguiente.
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

function stopLoop(reason = "⏹ Detenido por ti") {
  const wasActive = loop.status !== "idle" || loop.busy;
  loop.status = "idle";
  loop.runId++;
  clearTimer();
  if (loop.abort) {
    loop.abort.abort();
    loop.abort = null;
  }
  loop.thinking = null;
  loop.stepOnly = false;
  loop.statusText = "";
  if (wasActive && reason) {
    const r = room();
    r.messages.push({ id: uid("m"), role: "system", text: reason, at: Date.now() });
    persist();
  }
  updateTyping();
  rerenderMessages();
  updateControls();
  updateStatus();
}

async function stepOnce() {
  readTopicFromInput();
  const r = room();
  if (!r.topic) {
    toast("✍️ Primero escribe un tema para la sala.", "bad");
    return;
  }
  if (countConfiguredKeys().total === 0) {
    toast("🔑 Todavía no tienes llaves. Pégalas en ⚙️ Ajustes.", "bad");
    showView("ajustes");
    return;
  }
  if (loop.busy) {
    toast("Espera a que termine el turno actual.");
    return;
  }
  if (loop.status === "running") {
    toast("La sala está corriendo; usa ⏸ Pausar si quieres ir turno por turno.");
    return;
  }
  loop.stepOnly = true;
  loop.runId++;
  await tick(loop.runId, true);
}

async function tick(runId, single = false) {
  if (loop.busy) return;
  if (runId !== loop.runId) return;
  if (!single && loop.status !== "running") return;
  const r = room();

  const speaker = pickNextSpeaker(r, loop.forcedNext);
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
    const msg = await runAgentTurn(r, speaker, loop.abort.signal);
    if (runId !== loop.runId) return;
    r.messages.push(msg);
    r.turns += 1;
    r.updatedAt = Date.now();
    trimRoom(r);
    persist();
    loop.errorStreak = 0;
    ok = true;
    loop.thinking = null;
    updateTyping();
    appendMessage(msg);
  } catch (err) {
    if (runId !== loop.runId || err?.name === "AbortError" || /Cancelado/.test(err?.message || "")) return;
    loop.thinking = null;
    updateTyping();
    if (err?.noKeys) {
      toast(err.message, "bad");
      stopLoop("⏹ Faltan llaves de API");
      return;
    }
    loop.errorStreak++;
    const wait = Math.min(60, Math.round((err?.retryInMs || 15000) / 1000));
    const note = { id: uid("m"), role: "system", text: `⚠️ ${speaker.name} no pudo responder: ${String(err.message).slice(0, 180)}. Reintento en ${wait}s…`, at: Date.now() };
    r.messages.push(note);
    persist();
    appendMessage(note);
    waitMs = wait * 1000;
    if (loop.errorStreak >= 6 && loop.status === "running") {
      stopLoop("⏹ Se pausó sola: las llaves llevan varios intentos fallando. Revisa ⚙️ Ajustes → 🧪 Probar llaves.");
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
    loop.stepOnly = false;
    updateStatus();
    return;
  }
  if (loop.status !== "running") {
    updateStatus();
    return;
  }
  if (ok) setStatusText(`En vivo · siguiente turno en ${Math.round(waitMs / 1000)}s`);
  const still = await sleep(waitMs, runId);
  if (!still || loop.status !== "running") return;
  loop.statusText = "";
  tick(runId);
}

function doIntervene() {
  const ta = $("#intervene-text");
  if (!ta) return;
  const text = ta.value.trim();
  if (!text) return;
  const r = room();
  r.messages.push({ id: uid("m"), role: "user", name: "Alfredo", text, at: Date.now() });
  r.updatedAt = Date.now();
  persist();
  ta.value = "";
  ta.style.height = "auto";
  stickToBottom = true;
  appendMessage(r.messages[r.messages.length - 1]);
  scrollToBottom();
  if (loop.status === "running" && !loop.busy) {
    // responde de inmediato
    clearTimer();
    loop.runId++;
    tick(loop.runId);
  } else if (loop.status === "idle" && !loop.busy) {
    toast("🎤 Listo. Toca ▶ Iniciar o ⏭ Un turno para que te contesten.");
  }
}

function clearConversation() {
  const r = room();
  if (!r.messages.length) return;
  if (!confirm("¿Limpiar la conversación de esta sala? Los agentes se quedan igual.")) return;
  stopLoop("");
  r.messages = [];
  r.turns = 0;
  r.summary = "";
  r.summaryUpto = 0;
  persist();
  rerenderMessages();
  updateStatus();
  toast("🧹 Conversación limpia.", "ok");
}

/* ---------------- AGENTES ---------------- */
function renderAgentes() {
  const r = room();
  const v = $("#view-agentes");
  v.innerHTML = `<div class="page">
    <div class="card">
      <div class="row between"><h2>${esc(r.emoji || "💬")} ${esc(r.name)}</h2><button class="btn btn-sm" data-action="rename-room">✏️ Renombrar</button></div>
      <div class="muted small">${activeAgents(r).length} activos de ${r.agents.length} agentes · máximo ${MAX_AGENTS}</div>
    </div>
    <div class="section-title">Plantillas de salas (crea una sala nueva)</div>
    <div class="preset-grid">
      ${Object.values(ROOM_PRESETS).map((p) => `<button class="preset" data-action="new-room" data-preset="${p.id}"><span class="pe">${p.emoji}</span><b>${esc(p.name)}</b><small>${esc(p.desc)}</small></button>`).join("")}
    </div>
    <div class="section-title">Agentes de esta sala</div>
    ${r.agents.map((a) => `
      <div class="card agent-card ${a.muted ? "muted-agent" : ""}" style="--c:${esc(a.color)}">
        <div class="row between">
          <div><span style="font-size:22px">${esc(a.emoji)}</span> <span class="aname" style="color:${esc(a.color)}">${esc(a.name)}</span> <span class="muted small">${esc(a.title || "")}</span></div>
          <button class="btn btn-sm" data-action="toggle-mute" data-id="${a.id}">${a.muted ? "🔇 Silenciado" : "🔊 Activo"}</button>
        </div>
        ${a.stance ? `<div class="small" style="margin-top:4px"><b>Postura:</b> ${esc(a.stance)}</div>` : ""}
        <div class="small muted" style="margin-top:4px">${esc(a.personality)}</div>
        <div class="row" style="margin-top:8px">
          <button class="btn btn-sm" data-action="edit-agent" data-id="${a.id}">✏️ Editar</button>
          <button class="btn btn-sm btn-danger" data-action="delete-agent" data-id="${a.id}">🗑️ Borrar</button>
        </div>
      </div>`).join("")}
    <button class="btn btn-primary btn-full" data-action="add-agent" ${r.agents.length >= MAX_AGENTS ? "disabled" : ""}>➕ Agregar agente ${r.agents.length >= MAX_AGENTS ? "(máximo 6)" : ""}</button>
    <p class="help">Todos los personajes son adultos. Puedes silenciar a uno sin borrarlo.</p>
  </div>`;
}

let editingAgent = null;
function openAgentEditor(agent) {
  editingAgent = agent ? { ...agent } : { ...newAgentFrom({ name: "", emoji: AGENT_EMOJIS[Math.floor(Math.random() * AGENT_EMOJIS.length)], color: AGENT_COLORS[room().agents.length % AGENT_COLORS.length] }), isNew: true };
  const a = editingAgent;
  openModal(`
    <h2>${a.isNew ? "➕ Nuevo agente" : "✏️ Editar agente"}</h2>
    <div class="form-group"><label>Nombre</label><input id="ag-name" class="text-input" maxlength="30" value="${esc(a.name)}" placeholder="Ej. Karla" /></div>
    <div class="form-group"><label>Apodo / título</label><input id="ag-title" class="text-input" maxlength="40" value="${esc(a.title || "")}" placeholder="Ej. La Abogada del Diablo" /></div>
    <div class="form-group"><label>Avatar</label><div class="emoji-pick" id="ag-emoji-pick">
      ${[...new Set([a.emoji, ...AGENT_EMOJIS])].map((e) => `<button class="emoji-opt ${e === a.emoji ? "active" : ""}" data-action="pick-emoji" data-emoji="${esc(e)}">${esc(e)}</button>`).join("")}
    </div></div>
    <div class="form-group"><label>Color</label><div class="swatches" id="ag-color-pick">
      ${[...new Set([a.color, ...AGENT_COLORS])].map((c) => `<button class="swatch ${c === a.color ? "active" : ""}" style="background:${esc(c)}" data-action="pick-color" data-color="${esc(c)}"></button>`).join("")}
    </div></div>
    <div class="form-group"><label>Postura / enfoque</label><input id="ag-stance" class="text-input" maxlength="120" value="${esc(a.stance || "")}" placeholder="Ej. Siempre a favor de la tecnología" /></div>
    <div class="form-group"><label>Personalidad (cómo habla y piensa)</label><textarea id="ag-personality" class="textarea-input" rows="5" maxlength="900" placeholder="Ej. Adulto de 35 años, sarcástico, le encanta debatir…">${esc(a.personality || "")}</textarea>
      <span class="help">Describe a un personaje adulto.</span></div>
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
    emoji: a.emoji,
    color: a.color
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
  renderAgentes();
  updateHeader();
  toast("💾 Agente guardado.", "ok");
}

/* ---------------- HISTORIAL ---------------- */
function renderHistorial() {
  const v = $("#view-historial");
  const rooms = [...state.rooms].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  v.innerHTML = `<div class="page">
    <div class="card">
      <h2>🗂️ Historial de salas</h2>
      <div class="muted small">Cada sala guarda su tema, agentes y conversación en tu cel. Toca una para seguir donde se quedó.</div>
      <div class="row" style="margin-top:8px">
        <button class="btn btn-sm" data-action="copy-conv">📋 Copiar conversación</button>
        <button class="btn btn-sm" data-action="export-md">⬇ Exportar .md</button>
        <button class="btn btn-sm" data-action="export-txt">⬇ Exportar .txt</button>
      </div>
    </div>
    <div class="section-title">Nueva sala desde plantilla</div>
    <div class="preset-grid">
      ${Object.values(ROOM_PRESETS).map((p) => `<button class="preset" data-action="new-room" data-preset="${p.id}"><span class="pe">${p.emoji}</span><b>${esc(p.name)}</b><small>${esc(p.desc)}</small></button>`).join("")}
    </div>
    <div class="section-title">Salas guardadas (${rooms.length})</div>
    ${rooms.map((r) => {
      const agentMsgs = r.messages.filter((m) => m.role === "agent").length;
      const active = r.id === state.activeRoomId;
      return `<div class="card hist-item ${active ? "active" : ""}">
        <div class="row between"><b>${esc(r.emoji || "💬")} ${esc(r.name)}</b>${active ? `<span class="small" style="color:var(--accent2)">● Activa</span>` : ""}</div>
        <div class="small">${r.topic ? "Tema: " + esc(r.topic) : `<span class="muted">Sin tema todavía</span>`}</div>
        <div class="small muted">${r.agents.map((a) => esc(a.emoji) + " " + esc(a.name)).join(" · ")}</div>
        <div class="small muted">${agentMsgs} mensajes · ${fmtDate(r.updatedAt)}</div>
        <div class="row">
          ${active ? `<button class="btn btn-sm btn-primary" data-action="go-sala">💬 Ver sala</button>` : `<button class="btn btn-sm btn-primary" data-action="open-room" data-id="${r.id}">▶ Abrir / continuar</button>`}
          <button class="btn btn-sm" data-action="dup-room" data-id="${r.id}">📑 Duplicar</button>
          <button class="btn btn-sm btn-danger" data-action="delete-room" data-id="${r.id}">🗑️ Borrar</button>
        </div>
      </div>`;
    }).join("")}
  </div>`;
}

function switchRoom(id) {
  if (id === state.activeRoomId) return;
  stopLoop(loop.status !== "idle" || loop.busy ? "⏹ Detenido (cambiaste de sala)" : "");
  state.activeRoomId = id;
  persist();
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

async function copyConversation() {
  const text = roomToText(room(), false);
  try {
    await navigator.clipboard.writeText(text);
    toast("📋 Conversación copiada.", "ok");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast("📋 Conversación copiada.", "ok"); } catch { toast("No se pudo copiar. Usa Exportar.", "bad"); }
    ta.remove();
  }
}

/* ---------------- AJUSTES ---------------- */
function renderAjustes() {
  const v = $("#view-ajustes");
  const k = loadApiKeys();
  const prefs = loadApiPrefs();
  const c = countConfiguredKeys();
  v.innerHTML = `<div class="page">
    <div class="card">
      <h2>🔑 Tus llaves gratis (BYOK)</h2>
      <p class="small muted">Se guardan <b>solo en este celular</b> (localStorage). Nunca se suben a ningún lado. Tienes ${c.groq} Groq · ${c.gemini} Gemini · ${c.openrouter} OpenRouter.</p>
      ${c.total === 0 ? `<div class="notice" style="margin:0 0 10px">Todavía no hay llaves. Consigue una gratis en <b>console.groq.com</b> (API Keys) o <b>aistudio.google.com</b> (Get API key) y pégala aquí.</div>` : ""}
      <div class="form-group"><label>Llaves de Groq (una por línea)</label>
        <textarea id="api-groq" class="textarea-input mono" rows="4" placeholder="Pega aquí tus llaves de Groq, una por línea">${esc(k.groqKeys.join("\n"))}</textarea>
        <span class="help">Puedes poner varias: se usan por turnos y si una se satura, descansa 60 s y sigue otra.</span></div>
      <div class="form-group"><label>Llaves de Gemini (una por línea)</label>
        <textarea id="api-gemini" class="textarea-input mono" rows="3" placeholder="Pega aquí tus llaves de Gemini, una por línea">${esc(k.geminiKeys.join("\n"))}</textarea></div>
      <div class="form-group"><label>Llave de OpenRouter (opcional)</label>
        <input id="api-openrouter" type="password" class="text-input mono" value="${esc(k.openRouterKey)}" placeholder="Opcional" autocomplete="off" />
        <span class="help">Modelo gratis: <input id="api-or-model" class="text-input mono" style="margin-top:4px" value="${esc(prefs.openRouterModel)}" /></span></div>
      <div class="form-group"><label>Proveedor preferido</label>
        <select id="api-pref" class="select-input">
          <option value="auto" ${prefs.preferredProvider === "auto" ? "selected" : ""}>Automático (Groq → Gemini → OpenRouter)</option>
          <option value="groq" ${prefs.preferredProvider === "groq" ? "selected" : ""}>Groq primero</option>
          <option value="gemini" ${prefs.preferredProvider === "gemini" ? "selected" : ""}>Gemini primero</option>
          <option value="openrouter" ${prefs.preferredProvider === "openrouter" ? "selected" : ""}>OpenRouter primero</option>
        </select>
        <span class="help">Si uno falla o llega a su límite, la app brinca sola al siguiente para que la plática no se trabe.</span></div>
      <div class="row">
        <button class="btn btn-primary" data-action="save-keys">💾 Guardar llaves</button>
        <button class="btn" data-action="test-keys">🧪 Probar llaves</button>
      </div>
      <div class="test-results" id="test-results"></div>
    </div>

    <div class="card">
      <h2>📲 Instalar como app</h2>
      <p class="small muted">Instálala para abrirla a pantalla completa desde tu pantalla de inicio.</p>
      <button class="btn install-pwa-btn" data-action="install-pwa">📲 Instalar</button>
      <p class="help">Si no aparece la ventana: en Chrome toca <b>⋮ → Instalar app</b> (o “Agregar a pantalla principal”).</p>
    </div>

    <div class="card">
      <h2>💾 Respaldo</h2>
      <p class="small muted">Guarda o restaura tus salas, agentes e historial. <b>No incluye tus llaves.</b></p>
      <div class="row">
        <button class="btn" data-action="backup-export">⬇ Exportar respaldo JSON</button>
        <label class="btn">⬆ Importar respaldo<input id="backup-file" type="file" accept="application/json,.json" class="hidden" /></label>
      </div>
    </div>

    <div class="card">
      <h2>ℹ️ Sala IA</h2>
      <p class="small muted">Pon un tema y mira a varios agentes platicar o debatir sin parar hasta que tú toques ⏹ Detener. Puedes meter cuchara cuando quieras con 🎤. Todo corre en tu navegador con tus propias llaves gratis.</p>
    </div>
  </div>`;
  const bf = $("#backup-file");
  if (bf) bf.addEventListener("change", onBackupFile);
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
  return n;
}

async function runKeyTest() {
  saveKeysFromForm();
  const box = $("#test-results");
  if (countConfiguredKeys().total === 0) {
    box.innerHTML = `<div class="test-item bad">🔑 No hay llaves que probar. Pega al menos una llave de Groq o Gemini.</div>`;
    return;
  }
  box.innerHTML = `<div class="test-item">⏳ Probando llaves…</div>`;
  const results = await testAllKeys();
  box.innerHTML = results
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
      showView("historial");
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
    let reloadedForUpdate = false;
    // Cuando entra una versión nueva del service worker, recarga una vez para mostrar la UI nueva
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloadedForUpdate) return;
      reloadedForUpdate = true;
      if (loop.status !== "idle" || loop.busy) return; // no interrumpir una plática en curso
      persist();
      window.location.reload();
    });
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => reg.update()).catch((e) => console.warn("SW:", e));
  }
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) document.querySelectorAll(".install-pwa-btn").forEach((el) => el.classList.add("hidden"));
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    toast("📲 Sala IA instalada en tu pantalla de inicio.", "ok");
  });
}

async function handleInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    try { await deferredInstallPrompt.userChoice; } catch {}
    deferredInstallPrompt = null;
  } else {
    openModal(`<h2>📲 Instalar Sala IA</h2>
      <p>En <b>Chrome</b> toca <b>⋮</b> (arriba a la derecha) y luego <b>Instalar app</b> o <b>Agregar a pantalla principal</b>.</p>
      <p class="muted small">Así se abre a pantalla completa con su propio ícono.</p>
      <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">Entendido</button></div>`);
  }
}

/* ---------------- Eventos ---------------- */
document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  if (nav) {
    if (currentView === "sala") readTopicFromInput();
    showView(nav.dataset.nav);
    return;
  }
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const a = btn.dataset.action;
  const r = room();
  switch (a) {
    case "close-modal": closeModal(); break;
    case "install-pwa": handleInstall(); break;
    case "go-settings": showView("ajustes"); break;
    case "go-agentes": showView("agentes"); break;
    case "go-history": if (currentView === "sala") readTopicFromInput(); showView("historial"); break;
    case "go-sala": showView("sala"); break;
    case "toggle-setup": {
      setupCompact = !setupCompact;
      const s = $("#setup");
      s.classList.toggle("compact", setupCompact);
      btn.textContent = setupCompact ? "▾" : "▴";
      break;
    }
    case "pick-topic": {
      const inp = $("#topic-input");
      inp.value = btn.dataset.topic;
      r.topic = inp.value;
      persist();
      break;
    }
    case "set-mode":
      r.mode = btn.dataset.mode;
      persist();
      document.querySelectorAll("#mode-chips .chip").forEach((c) => c.classList.toggle("active", c.dataset.mode === r.mode));
      break;
    case "start":
      if (loop.status === "paused") resumeLoop();
      else startLoop();
      break;
    case "pause-resume":
      if (loop.status === "running") pauseLoop();
      else if (loop.status === "paused") resumeLoop();
      break;
    case "stop": stopLoop(); toast("⏹ Conversación detenida."); break;
    case "step": stepOnce(); break;
    case "clear": clearConversation(); break;
    case "intervene": doIntervene(); break;
    case "jump-bottom": stickToBottom = true; scrollToBottom(); break;
    case "give-word": {
      const ag = r.agents.find((x) => x.id === btn.dataset.id);
      if (!ag) break;
      if (ag.muted) { toast(`${ag.name} está silenciado. Actívalo en 🧑‍🤝‍🧑 Agentes.`); break; }
      loop.forcedNext = ag.id;
      const strip = $("#agent-strip");
      if (strip) strip.innerHTML = agentStripHtml(r);
      toast(`👆 ${ag.name} tiene la palabra en el siguiente turno.`);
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
      toast(`✨ Nueva sala: ${nr.name}`, "ok");
      showView("sala");
      break;
    }
    case "open-room": switchRoom(btn.dataset.id); showView("sala"); break;
    case "dup-room": {
      const src = state.rooms.find((x) => x.id === btn.dataset.id);
      if (!src) break;
      const copy = JSON.parse(JSON.stringify(src));
      copy.id = uid("sala");
      copy.name = src.name + " (copia)";
      copy.createdAt = copy.updatedAt = Date.now();
      state.rooms.push(copy);
      persist();
      renderHistorial();
      break;
    }
    case "delete-room": {
      const src = state.rooms.find((x) => x.id === btn.dataset.id);
      if (!src) break;
      if (!confirm(`¿Borrar la sala “${src.name}” con su conversación?`)) break;
      if (src.id === state.activeRoomId) stopLoop("");
      state.rooms = state.rooms.filter((x) => x.id !== src.id);
      if (!state.rooms.length) state.rooms.push(createRoomFromPreset("barrio"));
      if (!state.rooms.some((x) => x.id === state.activeRoomId)) state.activeRoomId = state.rooms[0].id;
      persist();
      renderHistorial();
      updateHeader();
      break;
    }
    case "rename-room": {
      const name = prompt("Nuevo nombre de la sala:", r.name);
      if (name && name.trim()) {
        r.name = name.trim().slice(0, 40);
        persist();
        renderAgentes();
        updateHeader();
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
      if (!confirm(`¿Borrar a ${ag.name} de esta sala?`)) break;
      r.agents = r.agents.filter((x) => x.id !== ag.id);
      persist();
      renderAgentes();
      break;
    }
    case "toggle-mute": {
      const ag = r.agents.find((x) => x.id === btn.dataset.id);
      if (!ag) break;
      if (!ag.muted && activeAgents(r).length <= 1) { toast("Debe quedar al menos 1 agente activo.", "bad"); break; }
      ag.muted = !ag.muted;
      persist();
      renderAgentes();
      break;
    }
    case "pick-emoji":
      if (editingAgent) editingAgent.emoji = btn.dataset.emoji;
      document.querySelectorAll(".emoji-opt").forEach((x) => x.classList.toggle("active", x === btn));
      break;
    case "pick-color":
      if (editingAgent) editingAgent.color = btn.dataset.color;
      document.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("active", x === btn));
      break;
    case "save-agent": saveAgentFromModal(); break;
    case "copy-conv": copyConversation(); break;
    case "export-md": downloadText(`sala-ia-${safeName(r.name)}.md`, roomToText(r, true), "text/markdown"); break;
    case "export-txt": downloadText(`sala-ia-${safeName(r.name)}.txt`, roomToText(r, false)); break;
    case "save-keys": saveKeysFromForm(); break;
    case "test-keys": runKeyTest(); break;
    case "backup-export": downloadText(`sala-ia-respaldo-${new Date().toISOString().slice(0, 10)}.json`, exportBackup(state), "application/json"); break;
  }
});

document.addEventListener("change", (e) => {
  const el = e.target.closest("[data-change]");
  if (!el) return;
  const r = room();
  if (el.dataset.change === "delay") r.delay = Number(el.value) || 3;
  if (el.dataset.change === "length") r.length = el.value;
  if (el.dataset.change === "order") r.order = el.value === "dynamic" ? "dynamic" : "round";
  persist();
});

document.addEventListener("input", (e) => {
  if (e.target && e.target.id === "topic-input") {
    room().topic = e.target.value;
  }
});
document.addEventListener("focusout", (e) => {
  if (e.target && e.target.id === "topic-input") persist();
});

// Guardar al salir
window.addEventListener("pagehide", () => persist());

initPwa();
showView("sala");
