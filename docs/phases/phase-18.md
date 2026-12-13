# Fase 18: documentación de la API (OpenAPI y Swagger UI)

**Objetivo:** encargo de Oscar (2026-12-12): una página de documentación con Swagger para la API de Tabiso Run. `docs/architecture.md` ya prometía una "API REST documentada con OpenAPI"; hoy no existe ni el documento ni la página.

**Reglas de la fase:** no se despliega nada. La documentación describe la API, no la cambia: ninguna ruta, permiso, validación ni respuesta cambia de comportamiento. Nada de secretos, claves, datos personales ni ejemplos con datos reales en el documento. La CSP no se relaja fuera de la ruta de la documentación, y Swagger UI se sirve desde nuestro origen (sin CDN ni peticiones a terceros). Si se añade una dependencia, mantenida, gratuita y de licencia permisiva, y se dice cuál y por qué en el PR.

**Decisiones tomadas sin Oscar (las más conservadoras y fáciles de deshacer; van a `docs/FINAL-REVIEW.md`):**
- **Dos documentos.** Uno **público** con lo que un tercero puede usar: rutas públicas del catálogo, cotización y solicitud, y las rutas a las que llega una clave de API (8.4) con sus alcances. Otro **completo** (panel y cuenta de cliente incluidos) que solo ve el personal con sesión iniciada.
- **"Try it out" apagado en producción** para el documento completo (no se ejecutan acciones de administración desde la documentación); en el público, solo lecturas.
- La página pública se puede apagar con un flag (`docs.public_api`), encendido en staging y apagado en producción hasta que Oscar lo decida.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 18.1 | Documento OpenAPI generado desde el código y página Swagger UI. | #151 | Alto | Hecha (respuestas sin esquema; ver huecos abajo) |
| 18.fix-1 | Generador de OpenAPI más estricto (notas menores del revisor de 18.1). | #153 | Bajo | Hecha |
| 18.fix-2 | E2E del vídeo de carrera estable: el foco vuelve al reproductor al cargar. | (este PR) | Medio | Hecha |
| 18.2 | Trabajo `e2e` de CI dividido en fragmentos sin quitar cobertura. | #152 | Medio | Hecha |
| 18.close | Cierre de fase 18. | (este PR) | Bajo | Hecha |

**Modelo:** riesgo alto (expone la superficie de la API, toca permisos y la CSP): Opus con esfuerzo alto, plan revisado por un Opus independiente antes del código y revisor antes de fusionar.

## Criterios de aceptación

- **18.1 (alto; Opus).**
  1. **Documento OpenAPI 3.1 generado desde el código**, no escrito a mano: rutas, métodos, parámetros, cuerpos y respuestas salen de los controladores y de los esquemas de validación compartidos (`packages/shared`), con los códigos de error del proyecto. Cada operación lleva su etiqueta de módulo, su seguridad (pública, sesión de cliente, sesión de personal con su permiso, clave de API con su alcance) y si exige paso reforzado.
  2. **Prueba de cobertura que impide que se desalinee:** toda ruta registrada en la aplicación aparece en el documento completo y viceversa (salvo una lista corta y justificada de exclusiones, como webhooks de pasarela y salud); la prueba falla si alguien añade una ruta sin documentar. El documento pasa un validador de OpenAPI.
  3. **Documento público** con solo las operaciones públicas y las alcanzables con clave de API; prueba de que ninguna ruta de administración, de cuenta de cliente ni interna aparece en él, y de que una clave de API no ve en él nada que no pueda llamar.
  4. **Sin fugas:** ningún secreto, clave, cabecera interna (`x-mt-proxied`, CSRF), dato personal ni valor real en esquemas o ejemplos; los ejemplos usan datos inventados evidentes. Prueba que busca patrones de secreto en el JSON generado.
  5. **Página Swagger UI** servida desde nuestro origen: `/docs/api` (pública, tras el flag `docs.public_api`) y una vista para personal dentro del panel con el documento completo (sesión y permiso de lectura de plataforma); los JSON en rutas hermanas con el mismo control de acceso. "Try it out" según las decisiones de arriba. Sin recursos de terceros; la CSP solo se amplía en esas rutas y lo justo, con prueba de cabeceras.
  6. **Accesible y con la marca:** cabecera y pie del sitio, título y texto de introducción por la capa de traducción (en-AU), enlace desde el pie ("API") solo si el flag está encendido; axe sin fallos graves propios (los internos de Swagger UI que no podamos arreglar se listan en el done).
  7. **Cliente tipado:** si `packages/shared` tiene un cliente de API escrito a mano, no se reescribe en esta tarea; se anota en el done si generarlo desde el OpenAPI es viable como tarea futura.
  8. `docs/architecture.md` y `docs/deploy/guide.md` al día (dónde está la página, el flag, cómo apagarla); e2e de las dos vistas y de los controles de acceso (anónimo no ve el completo; cliente tampoco).
- **18.2 (riesgo medio; Sonnet; sin dependencias nuevas; toca `.github/workflows/ci.yml`, que es una guarda).** Plan: `docs/plans/18.2-e2e-shards.md`. Sigue el modelo de 15.3.
  1. Cada fragmento de `e2e` tarda bastante menos de 10 minutos en una ejecución verde, sin subir `timeout-minutes` y sin quitar pruebas: mismo número de pruebas que antes (68 en 42 archivos), ninguna saltada, pendiente ni debilitada. Cada fragmento (`e2e-shard (i/3)`, `playwright --shard=i/3`) tiene su PostgreSQL, su compilación y su `global-setup`.
  2. El trabajo llamado exactamente `e2e` falla si cualquier fragmento falla, se salta o se cancela (`if: always()` y comprobación explícita), y falla si falta un informe, si una prueba de la lista completa no se ejecutó o se ejecutó dos veces, o si hay pruebas saltadas, inestables o fallidas (`scripts/check-e2e-shards.mjs`, con `scripts/check-e2e-shards.test.mjs` dentro de `pnpm lint`).
  3. `checks`, `compose-smoke`, `ubuntu-24.04` y `postgres:16` no cambian.
  4. `docs/done/18.2.md` da el número nuevo de check-runs en verde para la guarda de fusión y los tiempos de cada fragmento.

## Cierre (2026-12-12)

Las tres tareas están en `main` (#151, #153, #152). Todos los criterios tienen prueba o constancia en `docs/done/18.1.md`, `18.fix-1.md` y `18.2.md`. Huecos que quedan, sin bloquear la fase:

- **18.1 criterio 1, respuestas:** solo parcial. No existen esquemas de respuesta en la API, así que las respuestas de éxito salen como `x-mt-response-schema: 'undocumented'`; los errores sí están documentados. Documentar respuestas es tarea futura (y requisito para generar el cliente tipado, criterio 7).
- **18.1 criterio 6, accesibilidad:** cuatro fallos internos de Swagger UI que no se pueden arreglar desde fuera (segundo landmark `main`, tablas de parámetros sin celdas de cabecera, un id duplicado, `aria-controls` a nada); sin lector de pantalla real.
- **18.1 criterio 5:** navegadores distintos de Chrome sin verificar; el HTML de `/docs/api` construido sin API puede quedar en caché hasta 60 s.
- **18.2 criterio 1:** los tiempos por fragmento (4m25s a 6m04s) son de dos ejecuciones verdes; la evidencia son los runs 48834338300 y 48840212519 citados en el done.
- **18.2 criterio 2:** la guarda no fija un total esperado de pruebas (compara con `--list`), así que no detecta que se quite una prueba de la lista y de los fragmentos a la vez.
