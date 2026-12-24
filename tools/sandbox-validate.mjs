// 🧪 Sandbox de Validación de Sala IA (pasos 1 y 3 de El Camino)
// Ejecuta los parches del Taller Interno en un entorno aislado ANTES de
// integrarlos: sintaxis de todos los JS, humo de funciones intocables y
// consistencia de versión. Sin red, sin llaves, sin tocar datos.
// Uso: node tools/sandbox-validate.mjs [--json]
// Salida (API interna, paso 4): { ok, version, checks:[{name,ok,detail}], at }
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const checks = [];
const check = (name, fn) => {
  try { const detail = fn() || ""; checks.push({ name, ok: true, detail: String(detail) }); }
  catch (e) { checks.push({ name, ok: false, detail: String(e && e.message || e).slice(0, 400) }); }
};
const read = (p) => readFileSync(join(root, p), "utf8");
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

// 1) Sintaxis: cada JS propio compila en aislado (node --check)
for (const f of readdirSync(join(root, "js")).filter((x) => x.endsWith(".js"))) {
  check("sintaxis js/" + f, () => { execFileSync(process.execPath, ["--check", join(root, "js", f)]); return "ok"; });
}
check("sintaxis sw.js", () => { execFileSync(process.execPath, ["--check", join(root, "sw.js")]); return "ok"; });

// 2) Funciones intocables siguen presentes (nadie quita nada en un parche)
const templates = read("js/templates.js"), engine = read("js/engine.js"), ui = read("js/ui.js"), sw = read("sw.js");
check("Libertad sin restricciones presente", () => must(templates.includes("Libertad sin restricciones"), "desapareció el modo Libertad"));
check("Pura Sala Libre con araña", () => must(templates.includes("Sala Libre") && !templates.includes("Arquitectura de Enjambre"), "debe quedar solo Sala Libre"));
check("slider de cinismo", () => must(ui.includes("ag-cynicism") && engine.includes("cynicismInstruction"), "falta el slider de cinismo"));
check("smartBuffer de contexto", () => must(engine.includes("function smartBuffer"), "falta smartBuffer"));
check("validador de intención", () => must(engine.includes("function filterIntent") && engine.includes("function calculateEntropy"), "falta filterIntent"));
check("sin room is not defined", () => must(engine.includes("function messageLine(m, room"), "messageLine sin room (bug viejo)"));
check("memoria viva de agentes", () => must(read("js/store.js").includes("rememberAgentMemory") && engine.includes("MEMORIA VIVA"), "falta memoria viva"));
check("autoevaluación de la casa", () => must(ui.includes("self-eval") && ui.includes("Autoevaluación"), "falta autoevaluación"));
check("El Camino presente", () => must(existsSync(join(root, "js/camino.js")), "falta js/camino.js"));

// 3) Consistencia: versión de la UI == caché del service worker
check("versión UI == caché SW", () => {
  const vUi = (ui.match(/<h3>ℹ️ Sala IA (v[\d.]+)<\/h3>/) || [])[1];
  const vSw = (sw.match(/sala-ia-(v[\d.]+)/) || [])[1];
  must(vUi && vSw && vUi === vSw, `UI ${vUi} vs SW ${vSw}`);
  return vUi;
});

// 4) Nada de llaves quemadas en el código
check("sin llaves en el código", () => {
  const all = templates + engine + ui;
  must(!/(gsk_|sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})/.test(all), "parece una llave real en el código");
  return "limpio";
});

const version = (ui.match(/<h3>ℹ️ Sala IA (v[\d.]+)<\/h3>/) || [])[1] || "?";
const report = { ok: checks.every((c) => c.ok), version, checks, at: new Date().toISOString() };
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  for (const c of checks) console.log((c.ok ? "✅" : "❌") + " " + c.name + (c.detail ? " — " + c.detail : ""));
  console.log(report.ok ? `\n🧪 Sandbox OK · Sala IA ${version} · ${checks.length} checks` : "\n🧪 Sandbox FALLÓ: no integrar este parche");
}
process.exit(report.ok ? 0 : 1);
