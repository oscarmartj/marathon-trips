# Estado del proyecto

Claude actualiza este archivo al cerrar cada tarea. Cinco líneas como máximo por tarea; lo antiguo se resume.

En modo autónomo (`docs/autonomous.md`) lo actualiza solo el hilo de cierre de cada fase; el detalle de cada tarea está en `docs/done/`, lo bloqueado en `docs/BLOCKED.md` y lo que espera a Oscar en `docs/FINAL-REVIEW.md`.

## Ahora

Fase 12 cerrada (2026-12-03) y ampliada hasta 12.8 (2026-12-04). Migraciones en `main`: 0001 a 0045 (la 0046 es la siguiente libre).

- **Fases 0 a 12 completas; no hay siguiente tarea automática** (`phase-12.md` no define fase 13). La 12: interruptor de `es-ES` en el panel (12.1), plantillas de correo propias y envío de prueba (12.2), borradores de `terms`, `privacy` y `complaints` (12.3) y arreglo de una prueba dependiente de la fecha (12.4). Después: datos de contacto, fecha y plazos en los textos (12.5), proveedores de privacidad por categoría (12.6) y cláusulas de `terms` tras comparar con otros operadores (12.7).
- **Ninguna pasarela es `verified`:** sin modo real, claves reales ni cuentas externas. **Antes de cobrar:** publicar `terms` y resolver sus `[TO CONFIRM]` (ya no queda ninguno desde 12.8; falta correr la orden en el entorno real, quitar `legalReviewPending` en el panel y publicar) (orden `pnpm api:cli content:legal-drafts`, revisión legal).
- **Espera a Oscar:** `docs/BLOCKED.md` (lo externo) y `docs/FINAL-REVIEW.md` (sección de la fase 12 y bombas de tiempo de fechas fijas). Sigue abierto de la fase 9: criterio 4 PARCIAL y seguimientos 9.x.

- **Fase 13 (2026-12-04):** asistente de conexión de pasarelas en el panel (`/admin/gateways/connect`): 13.1a API (#117) y 13.1b web (#118) fusionadas; 13.1c (registro automático del webhook) bloqueada. El asistente solo trabaja con cuentas de prueba: el modo real sigue sin existir y exige un adaptador `verified`.

## Pendiente de Oscar

- Todo está en `docs/BLOCKED.md` (lo externo) y `docs/FINAL-REVIEW.md` (lo que revisar); no se abre al público nada sin repasarlos. Antes de cobrar: publicar la página `terms` (borrador de 12.3 por la orden de consola).

## Hecho

Fases 0 a 12 completas (con `9.fix-1`, `10.fix-1`); más 1.fix-1, 7.fix-1, 7.fix-2, 7.fix-3, 7.fix-4, 7.fix-5 y el arreglo de CI: ver `docs/done/`.

## Sin verificar

Docker no existe en el entorno de los hilos: `compose-smoke` solo corre en CI. Lector de pantalla y Lighthouse sobre un sitio desplegado, sin hacer. Detalle por tarea en `docs/done/` y en `docs/FINAL-REVIEW.md`.
