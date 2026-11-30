# Fase 10: decisiones de Oscar del 2026-11-29

**Objetivo:** convertir en tareas las respuestas de Oscar a la guía («Tu respuesta», 2026-11-29). Las decisiones sin código están en `docs/decisions.md`.

**Referencia:** `docs/done/10.*.md`, `docs/plans/10.3-sessions-and-customer-2fa.md`, `docs/plans/10.4-instant-booking.md`, `docs/plans/10.5-es-es-parity.md`.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 10.1 | Marca «Tabiso Run» y regla de ortografía («cancelled» permitido, «canceled» prohibido). | #91 | Bajo | Hecha con pendientes |
| 10.2 | Casilla `serviceMessageAck` en el panel de automatizaciones. | #94 | Medio | Hecha con pendientes |
| 10.3 | Sesiones abiertas (S-13) y 2FA opcional de cliente (S-14), migración 0042. | #92 | Alto | Hecha con pendientes (S-13 parcial) |
| 10.4 | Reserva inmediata confirmada por la pasarela, migración 0043. | #93 | Alto | Hecha con pendientes |
| 10.5 | es-ES completo en web pública y zona de cliente. | #96 | Medio | Hecha con pendientes |
| 10.fix-1 | e2e `customer-area` intermitente (`getByText('Ada')`). | #95 | Bajo | Hecha |

## Criterios de aceptación

- 10.1: el nombre visible sale solo del archivo de marca; la regla prohíbe «canceled» y admite «cancelled» (`copy.test.ts`).
- 10.2: la casilla aparece solo si la regla envía avisos al cliente, va sin marcar y la API rechaza un valor ausente o falso con 422.
- 10.3: lista y cierre de sesiones; TOTP opcional con códigos de recuperación tras el flag `auth.customer_two_factor`; quien no lo activa no ve cambios; la baja por consola se programa a 7 días.
- 10.4: la aprobación inmediata solo ocurre con cobro confirmado por aviso firmado; un cobro fallido deja `requested`; nada es inmediato en `live` sin pasarela `verified`; una solicitud con dinero no caduca sola; sin reembolso automático.
- 10.5: paridad de claves en los dos sentidos para web pública y zona de cliente; panel y acceso del personal solo en inglés; toda página `[locale]` fija el idioma.
- 10.fix-1: la comprobación de nombres de viajero no falla por subcadenas (patrón de palabra completa, sensible a mayúsculas).

## Revisión de Oscar

Disponibilidad del nombre y dominio; procedimiento de reinicio del 2FA y flag; activar la reserva inmediata con una pasarela `verified`; revisión nativa de es-ES. Lista ordenada en `docs/FINAL-REVIEW.md`.
