// Sala IA — Motor BYOK gratis (Groq multi-llave + Gemini multi-llave + OpenRouter opcional)
// Las llaves viven SOLO en localStorage del celular. Cero llaves en el código.

import { recordModelCall, rankModels } from "./evolution.js";

const KEYS_STORAGE = "sala_ia_keys_v1";
const PREFS_STORAGE = "sala_ia_api_prefs_v1";

export const GROQ_DEFAULT_MODELS = [
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "llama-3.3-70b-versatile"
];

export const GEMINI_DEFAULT_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.6-flash",
  "gemini-3.5-flash"
];

// Modelos de Groq que aceptan imágenes (visión)
export const GROQ_VISION_MODELS = ["qwen/qwen3.8-27b"];

export const OPENROUTER_DEFAULT_MODEL = "meta-llama/llama-3.3-70b-instruct:free";

const CURSOR_STORAGE = "sala_ia_api_cursor_v1";
let globalCursor = Number(localStorage.getItem(CURSOR_STORAGE) || "0") || 0;
let groqCursor = 0;
let geminiCursor = 0;
function advanceGlobalCursor(nextVal) {
  globalCursor = nextVal;
  try { localStorage.setItem(CURSOR_STORAGE, String(globalCursor)); } catch {}
}
const keyCooldownUntil = new Map();
const geminiNoThinking = new Set(); // modelos que rechazaron thinkingConfig

function parseLines(txt) {
  return String(txt || "")
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
}

export function loadApiKeys() {
  const empty = { groqKeys: [], geminiKeys: [], openRouterKey: "" };
  try {
    const raw = localStorage.getItem(KEYS_STORAGE);
    if (!raw) return empty;
    const p = JSON.parse(raw);
    return {
      groqKeys: Array.isArray(p.groqKeys) ? p.groqKeys.filter(Boolean) : [],
      geminiKeys: Array.isArray(p.geminiKeys) ? p.geminiKeys.filter(Boolean) : [],
      openRouterKey: typeof p.openRouterKey === "string" ? p.openRouterKey.trim() : ""
    };
  } catch {
    return empty;
  }
}

export function saveApiKeys({ groqText = "", geminiText = "", openRouterKey = "" }) {
  const data = {
    groqKeys: [...new Set(parseLines(groqText))],
    geminiKeys: [...new Set(parseLines(geminiText))],
    openRouterKey: String(openRouterKey || "").trim()
  };
  localStorage.setItem(KEYS_STORAGE, JSON.stringify(data));
  keyCooldownUntil.clear();
  return data;
}

export function loadApiPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_STORAGE) || "{}");
    return {
      preferredProvider: ["auto", "groq", "gemini", "openrouter"].includes(p.preferredProvider) ? p.preferredProvider : "auto",
      openRouterModel: typeof p.openRouterModel === "string" && p.openRouterModel.trim() ? p.openRouterModel.trim() : OPENROUTER_DEFAULT_MODEL
    };
  } catch {
    return { preferredProvider: "auto", openRouterModel: OPENROUTER_DEFAULT_MODEL };
  }
}

export function saveApiPrefs(prefs) {
  localStorage.setItem(PREFS_STORAGE, JSON.stringify({ ...loadApiPrefs(), ...prefs }));
}

export function countConfiguredKeys() {
  const k = loadApiKeys();
  return {
    groq: k.groqKeys.length,
    gemini: k.geminiKeys.length,
    openrouter: k.openRouterKey ? 1 : 0,
    total: k.groqKeys.length + k.geminiKeys.length + (k.openRouterKey ? 1 : 0)
  };
}

const isCoolingDown = (id) => Date.now() < (keyCooldownUntil.get(id) || 0);
const setCooldown = (id, ms = 60_000) => keyCooldownUntil.set(id, Date.now() + ms);

function isCancel(err, signal) {
  return !!signal?.aborted || err?.name === "AbortError" || /Cancelado/i.test(err?.message || "");
}

async function fetchWithTimeout(url, options, timeoutMs, externalSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("Timeout de API")), timeoutMs);
  const onAbort = () => ctrl.abort(new Error("Cancelado por el usuario"));
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw Object.assign(new Error("Cancelado por el usuario"), { name: "AbortError" });
    }
    externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (e) {
    if (externalSignal?.aborted) throw Object.assign(new Error("Cancelado por el usuario"), { name: "AbortError" });
    if (e?.name === "AbortError") {
      const t = new Error("Tiempo de espera agotado");
      t.status = 0;
      t.timeout = true;
      throw t;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
  }
}

function cleanText(t) {
  return String(t || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^<think>[\s\S]*$/i, "")
    .trim();
}

async function callGroq(key, keyLabel, model, systemPrompt, userPrompt, maxTokens, temperature, signal, images = null) {
  const t0 = performance.now();
  const res = await fetchWithTimeout(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: images && images.length
              ? [{ type: "text", text: userPrompt }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))]
              : userPrompt
          }
        ],
        temperature,
        max_tokens: maxTokens
      })
    },
    images && images.length ? 45_000 : 25_000,
    signal
  );
  const latencyMs = Math.round(performance.now() - t0);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || "Groq HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  const text = cleanText(data?.choices?.[0]?.message?.content);
  if (!text) {
    const err = new Error("Respuesta vacía");
    err.status = 204;
    throw err;
  }
  return { text, provider: "groq", keyLabel, model, latencyMs };
}

async function callGemini(key, keyLabel, model, systemPrompt, userPrompt, maxTokens, temperature, signal, images = null) {
  const t0 = performance.now();
  const cleanModel = model.replace(/^models\//, "");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const useThinking = !geminiNoThinking.has(cleanModel);
  const generationConfig = { temperature, maxOutputTokens: Math.max(maxTokens, 256) };
  if (useThinking) generationConfig.thinkingConfig = { thinkingBudget: 0 };

  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }, ...geminiImageParts(images)] }],
        generationConfig
      })
    },
    28_000,
    signal
  );
  const latencyMs = Math.round(performance.now() - t0);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || "Gemini HTTP " + res.status;
    if (useThinking && res.status === 400 && !/no longer available|not found/i.test(msg)) {
      geminiNoThinking.add(cleanModel);
      return callGemini(key, keyLabel, model, systemPrompt, userPrompt, maxTokens, temperature, signal, images);
    }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  const cand = data?.candidates?.[0];
  const parts = cand?.content?.parts || [];
  const text = cleanText(parts.filter((p) => !p.thought).map((p) => p.text || "").join(""));
  if (!text) {
    const err = new Error("Respuesta vacía o bloqueada (" + (cand?.finishReason || data?.promptFeedback?.blockReason || "sin detalle") + ")");
    err.status = 204;
    throw err;
  }
  return { text, provider: "gemini", keyLabel, model: cleanModel, latencyMs };
}

async function callOpenRouter(key, model, systemPrompt, userPrompt, maxTokens, temperature, signal, images = null) {
  const t0 = performance.now();
  // OpenRouter usa el mismo formato multimodal que OpenAI
  const orUserContent = images && images.length
    ? [{ type: "text", text: userPrompt }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))]
    : userPrompt;
  const res = await fetchWithTimeout(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
        "HTTP-Referer": window.location.origin,
        "X-Title": "Sala IA"
      },
      body: JSON.stringify({
        model: model || OPENROUTER_DEFAULT_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: orUserContent }
        ],
        temperature,
        max_tokens: maxTokens
      })
    },
    images && images.length ? 50_000 : 30_000,
    signal
  );
  const latencyMs = Math.round(performance.now() - t0);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const err = new Error(data?.error?.message || "OpenRouter HTTP " + res.status);
    err.status = data?.error?.code || res.status;
    throw err;
  }
  const text = cleanText(data?.choices?.[0]?.message?.content);
  if (!text) {
    const err = new Error("Respuesta vacía");
    err.status = 204;
    throw err;
  }
  return { text, provider: "openrouter", keyLabel: "OpenRouter", model: model || OPENROUTER_DEFAULT_MODEL, latencyMs };
}

function geminiImageParts(images) {
  if (!images || !images.length) return [];
  const out = [];
  for (const url of images) {
    const m = /^data:([^;]+);base64,(.*)$/s.exec(url || "");
    if (m) out.push({ inlineData: { mimeType: m[1], data: m[2] } });
  }
  return out;
}

function buildProviderOrder(preferred) {
  if (preferred === "gemini") return ["gemini", "groq", "openrouter"];
  if (preferred === "openrouter") return ["openrouter", "groq", "gemini"];
  return ["groq", "gemini", "openrouter"];
}

function isModelError(err) {
  const st = err?.status || 0;
  const msg = err?.message || "";
  return st === 404 || /no longer available|not found|does not exist|decommissioned|no endpoints/i.test(msg) || ((st === 400 || st === 403) && /model/i.test(msg));
}

function shouldCooldown(err) {
  const st = err?.status || 0;
  return st === 429 || st === 401 || st === 403 || st >= 500 || err?.timeout || st === 0;
}

/**
 * Genera una respuesta probando llaves y proveedores en orden.
 * Rotación round-robin de llaves; cooldown 60s ante 429/401/403/5xx/timeout.
 */
export async function generateCompletion({
  systemPrompt,
  userPrompt,
  maxTokens = 320,
  temperature = 0.9,
  signal = null,
  preferredProvider = null,
  images = null
}) {
  const hasImages = Array.isArray(images) && images.length > 0;
  const imgs = hasImages ? images.slice(-2) : null;
  const keys = loadApiKeys();
  if (keys.groqKeys.length === 0 && keys.geminiKeys.length === 0 && !keys.openRouterKey) {
    const e = new Error("Todavía no tienes llaves. Toca ⚙️ Ajustes y pega tus llaves gratis de Groq o Gemini.");
    e.noKeys = true;
    throw e;
  }
  const prefs = loadApiPrefs();
  const effectivePref = preferredProvider || prefs.preferredProvider || "auto";
  const errors = [];
  let earliestCooldown = Infinity;

  // Arma la cola de TODAS las llaves configuradas:
  // - En "auto": intercala Groq, Gemini y OpenRouter en un solo pool y rota 1 a 1 en cada turno.
  // - Con proveedor preferido: pone primero todas las llaves de ese proveedor (rotando entre ellas) y luego el resto.
  const groqSlots = keys.groqKeys.map((key, idx) => ({ prov: "groq", idx, key, keyId: "groq_" + idx, keyLabel: `Groq #${idx + 1}` }));
  const geminiSlots = keys.geminiKeys.map((key, idx) => ({ prov: "gemini", idx, key, keyId: "gemini_" + idx, keyLabel: `Gemini #${idx + 1}` }));
  const orSlots = keys.openRouterKey ? [{ prov: "openrouter", idx: 0, key: keys.openRouterKey, keyId: "openrouter", keyLabel: "OpenRouter" }] : [];

  let pool = [];
  if (effectivePref === "auto") {
    const maxLen = Math.max(groqSlots.length, geminiSlots.length, orSlots.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < groqSlots.length) pool.push(groqSlots[i]);
      if (i < geminiSlots.length) pool.push(geminiSlots[i]);
      if (i < orSlots.length) pool.push(orSlots[i]);
    }
    const start = pool.length ? (globalCursor % pool.length) : 0;
    pool = pool.slice(start).concat(pool.slice(0, start)).map((s, pos) => ({ ...s, nextCursor: (start + pos + 1) % pool.length }));
    advanceGlobalCursor((start + 1) % Math.max(1, pool.length));
  } else {
    const order = buildProviderOrder(effectivePref);
    for (const prov of order) {
      if (prov === "groq" && groqSlots.length) {
        const s = groqCursor % groqSlots.length;
        groqCursor = (s + 1) % groqSlots.length;
        pool.push(...groqSlots.slice(s), ...groqSlots.slice(0, s));
      } else if (prov === "gemini" && geminiSlots.length) {
        const s = geminiCursor % geminiSlots.length;
        geminiCursor = (s + 1) % geminiSlots.length;
        pool.push(...geminiSlots.slice(s), ...geminiSlots.slice(0, s));
      } else if (prov === "openrouter" && orSlots.length) {
        pool.push(...orSlots);
      }
    }
  }

  // Dos pasadas: la segunda ignora cooldowns por si todas las llaves están descansando
  for (let pass = 0; pass < 2; pass++) {
    const ignoreCooldown = pass === 1;
    for (const slot of pool) {
      if (signal?.aborted) throw Object.assign(new Error("Cancelado por el usuario"), { name: "AbortError" });
      if (!ignoreCooldown && isCoolingDown(slot.keyId)) {
        earliestCooldown = Math.min(earliestCooldown, keyCooldownUntil.get(slot.keyId));
        continue;
      }

      if (slot.prov === "groq") {
        const groqModels = hasImages ? rankModels("groq", GROQ_VISION_MODELS) : rankModels("groq", GROQ_DEFAULT_MODELS);
        for (const model of groqModels) {
          try {
            const res = await callGroq(slot.key, slot.keyLabel, model, systemPrompt, userPrompt, maxTokens, temperature, signal, imgs);
            recordModelCall({ provider: "groq", model: model, keyLabel: slot.keyLabel, ok: true, latencyMs: res.latencyMs, inChars: systemPrompt.length + userPrompt.length, outChars: res.text.length });
            if (typeof slot.nextCursor === "number") advanceGlobalCursor(slot.nextCursor);
            else groqCursor = (slot.idx + 1) % groqSlots.length;
            return res;
          } catch (err) {
            if (isCancel(err, signal)) throw err;
            recordModelCall({ provider: slot.prov, model, keyLabel: slot.keyLabel, ok: false, status: err.status, error: err.timeout ? "timeout" : err.message });
            if (pass === 0) errors.push(`${slot.keyLabel} (${model}): ${err.message}`);
            if (isModelError(err)) continue;
            if (shouldCooldown(err)) setCooldown(slot.keyId, 60_000);
            break;
          }
        }
      } else if (slot.prov === "gemini") {
        for (const model of rankModels("gemini", GEMINI_DEFAULT_MODELS)) {
          try {
            const res = await callGemini(slot.key, slot.keyLabel, model, systemPrompt, userPrompt, maxTokens, temperature, signal, imgs);
            recordModelCall({ provider: "gemini", model: res.model || model, keyLabel: slot.keyLabel, ok: true, latencyMs: res.latencyMs, inChars: systemPrompt.length + userPrompt.length, outChars: res.text.length });
            if (typeof slot.nextCursor === "number") advanceGlobalCursor(slot.nextCursor);
            else geminiCursor = (slot.idx + 1) % geminiSlots.length;
            return res;
          } catch (err) {
            if (isCancel(err, signal)) throw err;
            recordModelCall({ provider: slot.prov, model, keyLabel: slot.keyLabel, ok: false, status: err.status, error: err.timeout ? "timeout" : err.message });
            if (pass === 0) errors.push(`${slot.keyLabel} (${model}): ${err.message}`);
            if (isModelError(err)) continue;
            if (shouldCooldown(err)) setCooldown(slot.keyId, 60_000);
            break;
          }
        }
      } else if (slot.prov === "openrouter") {
        try {
          const res = await callOpenRouter(slot.key, prefs.openRouterModel, systemPrompt, userPrompt, maxTokens, temperature, signal, imgs);
          recordModelCall({ provider: "openrouter", model: res.model, keyLabel: slot.keyLabel, ok: true, latencyMs: res.latencyMs, inChars: systemPrompt.length + userPrompt.length, outChars: res.text.length });
          if (typeof slot.nextCursor === "number") advanceGlobalCursor(slot.nextCursor);
          return res;
        } catch (err) {
          if (isCancel(err, signal)) throw err;
          recordModelCall({ provider: "openrouter", model: prefs.openRouterModel, keyLabel: slot.keyLabel, ok: false, status: err.status, error: err.message });
          if (pass === 0) errors.push(`OpenRouter: ${err.message}`);
          if (shouldCooldown(err)) setCooldown(slot.keyId, 60_000);
        }
      }
    }
  }

  const e = new Error("Todas las llaves fallaron: " + (errors.slice(0, 3).join(" | ") || "en descanso por límite de uso"));
  e.allFailed = true;
  e.retryInMs = Number.isFinite(earliestCooldown) ? Math.max(5_000, earliestCooldown - Date.now()) : 20_000;
  throw e;
}

export async function testAllKeys() {
  const keys = loadApiKeys();
  const prefs = loadApiPrefs();
  const results = [];

  for (let i = 0; i < keys.groqKeys.length; i++) {
    const label = `Groq #${i + 1}`;
    let passed = false;
    let lastErr = "";
    for (const model of GROQ_DEFAULT_MODELS) {
      try {
        const r = await callGroq(keys.groqKeys[i], label, model, "Responde solo OK.", "Di OK", 16, 0.2, null);
        results.push({ provider: "groq", label, ok: true, model: r.model, latencyMs: r.latencyMs });
        passed = true;
        break;
      } catch (e) {
        lastErr = e.message;
        if (!isModelError(e)) break;
      }
    }
    if (!passed) results.push({ provider: "groq", label, ok: false, error: lastErr });
  }

  for (let i = 0; i < keys.geminiKeys.length; i++) {
    const label = `Gemini #${i + 1}`;
    let passed = false;
    let lastErr = "";
    for (const model of GEMINI_DEFAULT_MODELS) {
      try {
        const r = await callGemini(keys.geminiKeys[i], label, model, "Responde solo OK.", "Di OK", 16, 0.2, null);
        results.push({ provider: "gemini", label, ok: true, model: r.model, latencyMs: r.latencyMs });
        passed = true;
        break;
      } catch (e) {
        lastErr = e.message;
        if (!isModelError(e)) break;
      }
    }
    if (!passed) results.push({ provider: "gemini", label, ok: false, error: lastErr });
  }

  if (keys.openRouterKey) {
    try {
      const r = await callOpenRouter(keys.openRouterKey, prefs.openRouterModel, "Responde solo OK.", "Di OK", 16, 0.2, null);
      results.push({ provider: "openrouter", label: "OpenRouter", ok: true, model: r.model, latencyMs: r.latencyMs });
    } catch (e) {
      results.push({ provider: "openrouter", label: "OpenRouter", ok: false, error: e.message });
    }
  }
  return results;
}


/* ---------------- Búsqueda web con IA (herramienta "buscar") ---------------- */

const SEARCH_PROMPT =
  "Eres un buscador. Investiga en internet y responde en español con datos concretos y actuales sobre la consulta. " +
  "Da de 3 a 6 datos breves (cifras, fechas, nombres) y menciona la fuente cuando la sepas. Si no encuentras algo, dilo. Máximo 120 palabras.";

async function groqCompoundSearch(key, model, query, signal) {
  const res = await fetchWithTimeout(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SEARCH_PROMPT },
          { role: "user", content: query }
        ],
        temperature: 0.3,
        max_tokens: 600
      })
    },
    35_000,
    signal
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || "Groq HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  const msg = data?.choices?.[0]?.message || {};
  const text = cleanText(msg.content);
  if (!text) throw Object.assign(new Error("Sin resultados"), { status: 204 });
  const sources = [];
  for (const t of msg.executed_tools || []) {
    const out = typeof t.output === "string" ? t.output : JSON.stringify(t.output || "");
    for (const mm of out.matchAll(/https?:\/\/[^\s)\]"'>]+/g)) {
      if (sources.length < 3 && !sources.includes(mm[0])) sources.push(mm[0]);
    }
  }
  return { text, sources };
}

async function geminiSearch(key, model, query, signal) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SEARCH_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: query }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 700 }
      })
    },
    35_000,
    signal
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || "Gemini HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  const cand = data?.candidates?.[0] || {};
  const text = cleanText((cand.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join(""));
  if (!text) throw Object.assign(new Error("Sin resultados"), { status: 204 });
  const chunks = cand.groundingMetadata?.groundingChunks || [];
  const sources = chunks.map((c) => c.web?.title || c.web?.uri).filter(Boolean).slice(0, 3);
  return { text, sources, grounded: chunks.length > 0 };
}

let compoundUnavailable = false;
let geminiSearchUnavailableUntil = 0;

/**
 * Búsqueda web en vivo con IA: Groq Compound -> Gemini con Google Search.
 * Devuelve null si ninguna está disponible (el llamador usa Wikipedia).
 */
export async function aiWebSearch(query, signal = null) {
  const keys = loadApiKeys();
  if (!compoundUnavailable) {
    for (let i = 0; i < keys.groqKeys.length; i++) {
      if (isCoolingDown("groq_" + i)) continue;
      for (const model of ["groq/compound-mini", "groq/compound"]) {
        try {
          const r = await groqCompoundSearch(keys.groqKeys[i], model, query, signal);
          return { ...r, source: "Búsqueda web (Groq)" };
        } catch (err) {
          if (isCancel(err, signal)) throw err;
          if (isModelError(err) || /does not exist|do not have access/i.test(err.message || "")) {
            if (model === "groq/compound") compoundUnavailable = true;
            continue;
          }
          break; // otra llave
        }
      }
      if (compoundUnavailable) break;
    }
  }
  if (Date.now() > geminiSearchUnavailableUntil) {
    for (let i = 0; i < keys.geminiKeys.length; i++) {
      if (isCoolingDown("gemini_" + i)) continue;
      let quotaFails = 0;
      for (const model of GEMINI_DEFAULT_MODELS.slice(0, 3)) {
        try {
          const r = await geminiSearch(keys.geminiKeys[i], model, query, signal);
          return { text: r.text, sources: r.sources, source: "Google (Gemini)" };
        } catch (err) {
          if (isCancel(err, signal)) throw err;
          if (isModelError(err)) continue;
          if (err.status === 429) quotaFails++;
          break;
        }
      }
      if (quotaFails) geminiSearchUnavailableUntil = Date.now() + 10 * 60_000; // no gastar tiempo si no hay cuota de búsqueda
      break;
    }
  }
  return null;
}
