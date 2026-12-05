# Fase 15: portada y material de las carreras

**Objetivo:** encargo de Oscar (2026-12-05): que él elija qué carreras salen destacadas en la portada y, después, poder subir imágenes y material audiovisual de cada carrera.

**Reglas de la fase:** no se despliega nada, no se crean cuentas, no se usan claves reales. Sin precios ni pagos. Placeholders en la web: no se descargan fotos.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 15.1 | Carreras destacadas en la portada, elegidas por el propietario. | | Medio | En curso |
| 15.2a | Imágenes de las carreras: datos, subida y API (race media data model, upload pipeline and API). | #124 | Alto | Hecha (PR #124) |
| 15.2b | Imágenes y vídeos de las carreras en el panel (race media admin UI). Usar una imagen publica sus archivos y sube su versión: el panel toma `imageVersion` / `posterImageVersion` de la respuesta. | #126 | Medio | Hecha (PR #126) |
| 15.2c | Imágenes y vídeos en la web pública, con fachada de vídeo (public display and video facade). | #125 | Alto | Hecha (PR #125) |
| 15.3 | Trabajo `checks` de CI más rápido sin quitar cobertura: separado en `static`, `test-api` (4 fragmentos de Vitest, cada uno con su PostgreSQL) y `test-web`, y un trabajo final `checks` que solo pasa si todos pasan. | #127 | Medio | Hecha (PR #127) |

**Modelo:** 15.1 es de riesgo medio: Sonnet con esfuerzo medio, plan en `docs/plans/15.1-featured-races.md`, verificador antes de fusionar. 15.2 se divide en 15.2a (alto, Opus), 15.2b (medio, Sonnet) y 15.2c (alto, Opus), con un único plan revisado: `docs/plans/15.2-race-media.md`. 15.2b y 15.2c dependen de 15.2a y pueden ir en paralelo.

## Criterios de aceptación

- **15.1 (riesgo medio; Sonnet; una migración (0046), sin dependencias nuevas).**
  1. **Datos.** `races.featuredRank` (nulo, único entre no nulos, 1 a 1000) y una restricción que impide una posición en una carrera que no esté publicada, sea de demostración o esté borrada. Prueba: `apps/api/test/modules/catalogue/featured-races.test.ts` y las pruebas de convenciones del esquema.
  2. **Destacar y quitar.** `PUT /admin/catalogue/races/:id/featured` con permiso `catalogue.race.manage`, versión optimista y auditoría; solo carreras publicadas, no demo y no borradas; máximo seis con error claro (`featured_limit_reached`).
  3. **Orden atómico.** `PUT /admin/catalogue/featured-races/order` reescribe el orden en una transacción, exige el mismo conjunto (`featured_set_changed`) y no deja huecos ni posiciones repetidas.
  4. **Sin entradas muertas.** Despublicar, archivar o borrar una carrera la quita de la lista y cierra el hueco en la misma transacción.
  5. **API pública.** `GET /catalogue/featured-races` devuelve las carreras en orden con el mismo resumen que `/catalogue/races`.
  6. **Panel.** Sección "Featured on home page" en la carrera y lista ordenada con botones subir y bajar (teclado, sin arrastrar), con aviso hablado del cambio; todo el texto por `en-AU.admin.json`.
  7. **Portada.** Muestra las destacadas en orden bajo un título de `en-AU.json`; sin destacadas, el comportamiento anterior (próximas carreras). Sigue estática con `revalidate = 60`; ningún precio en el navegador.
  8. **Refresco.** Tras un cambio, el panel pide `POST /admin/races/featured/refresh` (CSRF, sesión y permiso) que purga la etiqueta y la portada; prueba de la ruta y de que la portada usa la etiqueta.
  9. **Pruebas.** API en tablas con caminos de fallo (límite, no publicada, demo, posición repetida, orden atómico, versión, permiso, auditoría), componentes web y e2e `featured-races.spec.ts` (destacar dos, reordenar, verlas en la portada en ese orden, quitar). WCAG 2.2 AA con axe.
  10. **Constancia.** `docs/done/15.1.md`; `docs/autonomous.md` tiene las filas 15.1 y 15.2 y `scripts/check-dependency-table.mjs` pasa.
- **15.2a (riesgo alto; Opus; una migración (0047), una dependencia nueva: `sharp`).** Datos, subida y API, según `docs/plans/15.2-race-media.md` (secciones 1 a 8; pruebas de la sección 9).
  1. Migración `0047_race_media` (con `media_purge_queue`) que pasa las convenciones y las pruebas de migración (sección 4).
  2. La subida acepta solo JPEG, PNG, WebP y AVIF por bytes mágicos y formato del decodificador, con los límites de 2.2 y 2.4 en cada capa (pruebas 1 a 8).
  3. Ningún cuerpo se lee antes de que pasen sesión, CSRF y permiso, en el proxy web y en la API; el proxy transmite en flujo, como máximo 2 a la vez (pruebas 23 y 24).
  4. Todo archivo guardado o servido se recodifica sin metadatos (prueba 9).
  5. Derivados con dimensiones guardadas; el punto focal regenera con claves nuevas; cola de purga y barrido de huérfanos; nunca un estado a medias (pruebas 15 y 16).
  6. Permiso `catalogue.media.manage` (solo propietarios por defecto), CSRF, límite de frecuencia y auditoría (pruebas 11 a 13).
  7. Imagen principal, galería y vídeo: regla de aprobación, bloqueos, versiones, tope, borrar en uso, retirada (takedown) y carreras borradas (pruebas 14, 17 a 19, 25 a 27).
  8. El analizador de enlaces de vídeo guarda solo proveedor e id (tabla de lista permitida); bandera `catalogue.video_embeds` registrada y apagada.
  9. Volumen `publicmedia`; los dos Caddyfile; reglas de `check-deploy-config`; ruta de desarrollo de la API y reescritura `/media` de Next; `media:rebuild`, `media:retirements-list|reapply`; paso en la guía de restauración (pruebas 20, 22 y 28).
  10. `sharp` añadido con su motivo en el PR; camino "procesado no disponible" (prueba 21).
  11. API pública `mainImage` y `gallery` (sección 6, comprobación de afirmaciones al leer); tipos compartidos; ruta de vista previa del panel (sección 7); ruta web de revalidación de la página de la carrera, `/races` y la portada.
- **15.2b (riesgo medio; Sonnet).** Panel, sección 7 del plan.
  1. Subida con botón y zona de arrastre, progreso y errores traducidos para cada código de la API.
  2. El formulario de detalles exige texto alternativo, derechos y las reglas de crédito y licencia antes de usar la imagen.
  3. Punto focal con puntero y teclado; vistas previas como tarjeta, cabecera y tarjeta social (por la ruta de vista previa).
  4. (Contrato de 15.2a: imagen principal, añadir a la galería y póster devuelven `imageVersion` o `posterImageVersion`, la versión nueva de la imagen tras publicarla; el panel la usa en el siguiente cambio sin recargar.) Reordenar la galería con botones y avisos hablados; formulario de vídeo; borrar con el mensaje de uso; retirada con motivo; llama a la ruta de revalidación tras cada cambio.
  5. Auditoría axe limpia y e2e solo con teclado de 1 a 4; todo el texto en `en-AU.json`.
- **15.3 (riesgo medio; Sonnet; sin dependencias nuevas; toca `.github/workflows/ci.yml`, que es una guarda).** Plan: `docs/plans/15.3-ci-speed.md`.
  1. `checks` tarda 10 minutos o menos en una ejecución verde, sin subir `timeout-minutes` y sin quitar pruebas: mismo número de pruebas que antes (6174 en la última ejecución sin dividir).
  2. El trabajo llamado exactamente `checks` falla si cualquier trabajo del que depende falla, se salta o se cancela (`if: always()` y comprobación explícita), y falla si falta un fragmento, si un archivo de pruebas no se ejecutó o se ejecutó dos veces, o si hay pruebas saltadas, pendientes o fallidas (`scripts/check-no-skipped.mjs --dir`, con `scripts/check-no-skipped.test.mjs`).
  3. `e2e` y `compose-smoke` no cambian; `ubuntu-24.04` y `postgres:16` se mantienen.
  4. `docs/done/15.3.md` da el número nuevo de check-runs en verde para la guarda de fusión.
- **15.2c (riesgo alto; Opus).** Web pública, sección 6 y 5 del plan.
  1. Imagen principal en resultados, lista, tarjetas destacadas de la portada y cabecera de la carrera; marcador de posición si no hay; ancho y alto puestos.
  2. OG/Twitter, `image` de JSON-LD e imágenes del sitemap usan `og`/`hero` con direcciones absolutas (`siteUrl()`); la imagen dibujada queda de reserva.
  3. Galería con pies y créditos; reglas de texto alternativo de la sección 6.
  4. Fachada de vídeo: ninguna petición ni cookie de terceros antes del clic (registro de peticiones en e2e); atributos del iframe; enlace sin JavaScript; nada se muestra con `catalogue.video_embeds` apagada.
  5. `frame-src` de la CSP ampliado solo en `/races/[slug]` y solo a los dos dominios; pruebas unitarias y e2e de cabeceras.
  6. Las páginas de carrera siguen estáticas o incrementales (prueba de renderizado estático).

## Revisión de Oscar

1. Elegir las carreras destacadas en el panel y comprobar la portada en un servidor real (la purga de caché solo se ha probado contra el servidor local).
2. (15.2) Conseguir fotos con derechos (propias o con permiso escrito) y rellenar los créditos; aprobar el texto de privacidad de la sección 5 del plan antes de encender `catalogue.video_embeds`; decidir si pueden salir corredores identificables en la galería.
3. (15.2a) Validar los dos Caddyfile con `caddy validate` en el servidor antes de desplegar (aquí solo se comprobaron con `scripts/check-deploy-config.mjs`).
