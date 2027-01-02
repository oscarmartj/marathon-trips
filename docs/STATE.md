# Estado del proyecto

Claude actualiza este archivo al cerrar cada tarea. Cinco líneas como máximo por tarea; lo antiguo se resume.

En modo autónomo (`docs/autonomous.md`) lo actualiza solo el hilo de cierre de cada fase; el detalle de cada tarea está en `docs/done/`, lo bloqueado en `docs/BLOCKED.md` y lo que espera a Oscar en `docs/FINAL-REVIEW.md`.

## Ahora

Fases 0 a 13 cerradas; fases 14 a 24 en `main` (la 22 completa; la 23 sin la 23.2, 23.8 y 23.9; la 24 sin la 24.16). Migraciones en `main`: 0001 a 0060 salvo la 0056 (no se usará), más 0063, 0065, 0067, 0069 y 0070; 0056, 0061, 0062, 0064, 0066 y 0068 quedaron sin usar y la siguiente nueva es la 0071.

- **Fases 0 a 12 completas; no hay siguiente tarea automática** (`phase-12.md` no define fase 13). La 12: interruptor de `es-ES` en el panel (12.1), plantillas de correo propias y envío de prueba (12.2), borradores de `terms`, `privacy` y `complaints` (12.3) y arreglo de una prueba dependiente de la fecha (12.4). Después: datos de contacto, fecha y plazos en los textos (12.5), proveedores de privacidad por categoría (12.6) y cláusulas de `terms` tras comparar con otros operadores (12.7).
- **Ninguna pasarela es `verified`:** sin modo real, claves reales ni cuentas externas. **Antes de cobrar:** publicar `terms` y resolver sus `[TO CONFIRM]` (ya no queda ninguno desde 12.8; falta correr la orden en el entorno real, quitar `legalReviewPending` en el panel y publicar) (orden `pnpm api:cli content:legal-drafts`, revisión legal).
- **Espera a Oscar:** `docs/BLOCKED.md` (lo externo) y `docs/FINAL-REVIEW.md` (sección de la fase 12 y bombas de tiempo de fechas fijas). Sigue abierto de la fase 9: criterio 4 PARCIAL y seguimientos 9.x.

- **Fase 13 (2026-12-04):** asistente de conexión de pasarelas en el panel (`/admin/gateways/connect`): 13.1a API (#117) y 13.1b web (#118) fusionadas; 13.1c (registro automático del webhook) bloqueada. El asistente solo trabaja con cuentas de prueba: el modo real sigue sin existir y exige un adaptador `verified`.

- **Fase 14 (2026-12-05):** 14.1 arranque de staging (`scripts/deploy/bootstrap.sh`, `deploy/docker-compose.staging.yml`, guía; #120) y 14.2 formulario de carrera con país, ciudad y zona horaria enlazados y fecha exacta (#121).
- **Fase 15 (2026-12-05):** 15.1 carreras destacadas en la portada (#123, migración 0046); 15.2a datos e API de imágenes con `sharp` (#124, migración 0047), 15.2b panel de imágenes (#126) y 15.2c imágenes y fachada de vídeo en la web pública (#125); 15.3 `checks` de CI dividido en trabajos paralelos (#127; 9 comprobaciones por commit, 12 desde 18.2). Vídeos apagados (`catalogue.video_embeds`) hasta que Oscar apruebe el texto de privacidad.

- **Fase 16 (2026-12-08):** panel de paquetes más fácil y extras por carrera. 16.1a catálogo de extras por carrera (#135, migración 0049, une extras por coincidencia exacta) y 16.1b su panel (#137); 16.2 stock que se borra o cambia de tipo si no se usa (#134); 16.3 paquete por pasos con lista de lo que falta y precios en el borrador (#138); 16.4 duplicar paquete (#136); 16.5 hoteles de la ciudad de la carrera (#133).
- **Fase 16, pendiente:** el e2e de plantillas fallaba a veces en CI por un borrador ajeno; arreglo en `16.fix-1` (#139). Tras desplegar staging, ver `docs/FINAL-REVIEW.md` (sección de la fase 16).

- **Fase 17 (2026-12-11):** rediseño de la web pública, aprobado por Oscar desde las maquetas de `docs/design/phase-17/`. 17.1 marca, Archivo Black e Inter autoalojadas y componentes (#142); 17.2 historia de la carrera e itinerario (#143, migración 0050); 17.3 colecciones y "Leaving soon" (#145, migración 0051); 17.4 precio "desde" por paquete del motor de precios (#144); 17.5 portada (#147), 17.6 página de carrera (#148), 17.7 resto de la web (#146).
- **Fase 17, pendiente:** sin fotos ni textos de "Race story" la web se ve con arte de marca y sin esas secciones; tras desplegar staging ver `docs/FINAL-REVIEW.md` (fase 17).

- **Fase 18 (2026-12-12):** documentación de la API. 18.1 dos documentos OpenAPI 3.1 generados del código y Swagger UI autoalojado: `/docs/api` (público, tras `docs.public_api`) y `/admin/api-docs` (personal con `platform.system.read`) (#151); 18.fix-1 generador más estricto (#153); 18.2 el `e2e` de CI en 3 fragmentos con un trabajo `e2e` que actúa de guarda (#152).
- **Fase 18, pendiente:** respuestas sin esquema; Oscar decide si enciende `docs.public_api` en producción (`docs/FINAL-REVIEW.md`). CI: **12 check-runs por commit** (`static`, `test-api` x4, `test-web`, `checks`, `e2e-shard` x3, `e2e`, `compose-smoke`). Sin migraciones nuevas.

- **Fase 19 (2026-12-19):** panel para una sola persona tras una auditoría de tres agentes (`docs/research/admin-audit/`). 19.1 menú de 7 grupos, cabecera y confirmación de lo destructivo por un registro de peticiones (#159); 19.2 ocho arreglos de la auditoría (#157); 19.3 buscador global sin acentos (#163, migración 0052); 19.4 datos bancarios y transferencias (#158).
- 19.5 lista "What's left before this trip is on sale" (#164); 19.6 editor de paquete con barra, extra y hotel en el sitio (#167); 19.7 ficha de reserva y cliente (#166); 19.8 portada "Needs you", carrera con pestañas y glosario (#169); 19.9 asistente "New trip" (#170); arreglos 19.fix-1 a 19.fix-8 (#160–#162, #165, #168, #171–#173).
- Medición repetida (`D-after.md`): F1 de 36 clics, 28 campos y 5 pantallas a 18, 14 y 1 con el asistente; registrar una transferencia y crear la guía, antes imposibles, ya funcionan; 8 de 12 fricciones resueltas y 4 a medias, los 10 fallos resueltos.
- **Fase 19, arreglos finales (2026-12-19):** 19.fix-10 la distancia de la carrera sigue al tipo (#176) y 19.fix-9 el precio de acompañante es lo que se ve y los precios que faltan se nombran (#177). Quedan límites menores, ver `docs/FINAL-REVIEW.md`.
- **Fase 19, pendiente de Oscar:** redesplegar staging desde `main` con migraciones hasta 0052 y decidir los puntos de `docs/FINAL-REVIEW.md` (fase 19).

- **Fase 20 (2026-12-24):** pagar dentro de la web con Stripe (#182, #183, #185, migración 0053) y "Can customers pay?" en el panel (#181); 20.fix-1 control del libro (#184) y 20.fix-2 pago atascado (#186). Sin probar contra Stripe real.
- Una pasarela conectada en el panel ya no cobra sola: hay que activarla y pulsar "Offer … to customers". Las cuentas nuevas de Stripe con clave publicable nacen cobrando dentro de la web; las que ya existían no cambian.
- **Fase 20, pendiente de Oscar:** actualizar staging hasta la 0053 y probar con claves de prueba (`docs/FINAL-REVIEW.md`, fase 20). PayPal y Airwallex incrustados, fuera de la fase.

- **Fase 21 (2026-12-30):** seis arreglos (#188 a #193): imágenes sin archivos de entorno, SMTP con TLS y buzón de staging, listas de habitaciones y traslados, ediciones canceladas o terminadas sin venta (migración 0054), redirecciones y barrido de disputas.
- **Fase 21, pendiente de Oscar:** reconstruir imágenes, consulta antes de la 0054, proveedor SMTP y decisiones (`docs/FINAL-REVIEW.md`, fase 21). Siguiente lote: cambio de fechas con reservas vivas, sin construir.

- **Fase 22 (2026-12-30):** segunda tanda de arreglos (#195, #196, #198 a #203): traslado de fechas con reservas, permisos de contenido, entrada del personal, palabras de acreditación, cierre de sesión y bajas, exportación de datos, plazos y auditoría.
- **Fase 22, pendiente de Oscar:** actualizar el servidor con las migraciones 0055, 0057 a 0060 y 0070; pasos y decisiones en `docs/FINAL-REVIEW.md` (fase 22).

- **Fase 23 (2026-12-31):** que las pruebas signifiquen algo (#205 a #211): tareas en segundo plano probadas, fechas derivadas de hoy, duraciones, topes y permisos fijados, aviso de interruptores y formularios antes de los scripts. Sin migraciones nuevas.
- **Fase 23, pendiente:** 23.2, 23.8 y 23.9, desbloqueadas y sin empezar: esperan el visto bueno y el orden de Oscar; pasos y decisiones en `docs/FINAL-REVIEW.md` (fase 23).

- **Fase 24 (2026-12-31):** operaciones (#213 a #227): migraciones aparte de la API, restaurar sin reenviar de más, cambio de la clave de cifrado, correo que reintenta, salud y monitor, registros sin datos personales y comprobaciones de CI.
- **Fase 24, pendiente:** la 24.16 y parte del cambio de claves, desbloqueadas y sin empezar (visto bueno de Oscar); nada ensayado en un servidor; pasos y decisiones en `docs/FINAL-REVIEW.md` (fase 24).
- **24.17 (2026-12-31, #229):** arregladas dos comprobaciones que fallaban sin cambio del producto (registros de Caddy en CI y selector de país en la prueba de navegador).

- **22.2 fusionada (2027-01-02, #197), fase 22 completa:** tras una cuarta ronda de revisión («aprobar»). El dinero retenido, los pagos que no cuadran, las credenciales rechazadas y los avisos atascados tienen salida para el personal; migración 0070.

- **Paso reforzado del owner (2026-12-06, #129 y #130):** el TOTP de entrada vale toda la sesión del owner, salvo personal, roles, claves de API, pasarelas, datos de cobro, destino de reembolsos y borrado de datos personales. Tras desplegar, los owners deben volver a entrar.

## Pendiente de Oscar

- Todo está en `docs/BLOCKED.md` (lo externo) y `docs/FINAL-REVIEW.md` (lo que revisar); no se abre al público nada sin repasarlos. Antes de cobrar: publicar la página `terms` (borrador de 12.3 por la orden de consola).

## Hecho

Fases 0 a 22 completas, la 23 salvo la 23.2, 23.8 y 23.9, y la 24 salvo la 24.16 (con `9.fix-1`, `10.fix-1`); más 1.fix-1, 7.fix-1, 7.fix-2, 7.fix-3, 7.fix-4, 7.fix-5 y el arreglo de CI: ver `docs/done/`.

## Sin verificar

Docker no existe en el entorno de los hilos: `compose-smoke` solo corre en CI. Lector de pantalla y Lighthouse sobre un sitio desplegado, sin hacer. Detalle por tarea en `docs/done/` y en `docs/FINAL-REVIEW.md`.
