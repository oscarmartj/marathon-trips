# Estado del proyecto

Claude actualiza este archivo al cerrar cada tarea. Cinco líneas como máximo por tarea; lo antiguo se resume.

En modo autónomo (`docs/autonomous.md`) lo actualiza solo el hilo de cierre de cada fase; el detalle de cada tarea está en `docs/done/`, lo bloqueado en `docs/BLOCKED.md` y lo que espera a Oscar en `docs/FINAL-REVIEW.md`.

## Ahora

Cierre de la fase 10 (2026-11-29). Migraciones en `main`: 0001 a 0043 (la 0044 sigue libre).

- **Fases 0 a 10 completas; no hay siguiente tarea automática.** La 10 recoge las decisiones de Oscar del 2026-11-29: marca «Tabiso Run» (10.1), casilla `serviceMessageAck` (10.2), sesiones y 2FA de cliente (10.3), reserva inmediata (10.4), es-ES completo (10.5) y `10.fix-1`.
- **Ninguna pasarela es `verified`:** nada es inmediato ni real; sin modo real, claves reales ni cuentas externas. Pasarelas deseadas: Stripe, PayID, transferencia, Zip, Link y tarjetas.
- **Espera a Oscar (por orden):** disponibilidad de nombre y dominio; sandbox y confirmaciones escritas; contable; permisos owner; 2FA (procedimiento y flag), reserva inmediata y revisión nativa de es-ES. Detalle en `docs/FINAL-REVIEW.md` y `docs/BLOCKED.md`.
- **Sigue abierto de la fase 9:** criterio 4 PARCIAL (núcleo tocado en 13 archivos); seguimientos 9.1-F1/F2, 9.2-F1 a F6, 9.3-F1 a F8. `test/ops/backup.test.ts` pide superusuario de PostgreSQL (hueco de entorno).

## Pendiente de Oscar

- Todo está en `docs/BLOCKED.md` (lo externo) y `docs/FINAL-REVIEW.md` (lo que revisar); no se abre al público nada sin repasarlos. Antes de cobrar: publicar la página `terms`.

## Hecho

Fases 0 a 10 completas (con `9.fix-1`, `10.fix-1`); más 1.fix-1, 7.fix-1, 7.fix-2, 7.fix-3, 7.fix-4, 7.fix-5 y el arreglo de CI: ver `docs/done/`.

## Sin verificar

Docker no existe en el entorno de los hilos: `compose-smoke` solo corre en CI. Lector de pantalla y Lighthouse sobre un sitio desplegado, sin hacer. Detalle por tarea en `docs/done/` y en `docs/FINAL-REVIEW.md`.
