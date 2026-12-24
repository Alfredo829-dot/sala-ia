# 🧪 Sandbox de Validación — API interna (paso 4 de El Camino)

## Flujo Autopilot (paso 5)
1. GENERADOR propone un parche en puro código.
2. OPTIMIZADOR lo analiza, lo corrige y lo marca `[[ENTREGABLE: PARCHE — archivo | código completo]]`.
3. El parche se aplica en una rama y el Sandbox lo valida en aislado.
4. Si pasa, GitHub Actions abre/actualiza la PR hacia `main` sola.
5. Alfredo solo decide el merge. Nadie pega código a mano.

## Contrato Sandbox → CI/CD
Comando: `node tools/sandbox-validate.mjs --json`
Exit code: `0` = integrar, `1` = no integrar.
Reporte JSON:
```json
{ "ok": true, "version": "v4.9.7", "at": "ISO-8601",
  "checks": [ { "name": "sintaxis js/engine.js", "ok": true, "detail": "ok" } ] }
```
Checks: sintaxis de cada JS, Libertad sin restricciones presente, dúo del
Taller, slider de cinismo, smartBuffer, validador de intención, El Camino,
versión UI == caché SW y cero llaves en el código.
