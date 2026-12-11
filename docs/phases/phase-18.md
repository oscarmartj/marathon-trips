# Fase 18: documentación de la API (OpenAPI y Swagger UI)

**Objetivo:** encargo de Oscar (2026-12-12): una página de documentación con Swagger para la API de Tabiso Run. `docs/architecture.md` ya prometía una "API REST documentada con OpenAPI"; hoy no existe ni el documento ni la página.

**Reglas de la fase:** no se despliega nada. La documentación describe la API, no la cambia: ninguna ruta, permiso, validación ni respuesta cambia de comportamiento. Nada de secretos, claves, datos personales ni ejemplos con datos reales en el documento. La CSP no se relaja fuera de la ruta de la documentación, y Swagger UI se sirve desde nuestro origen (sin CDN ni peticiones a terceros). Si se añade una dependencia, mantenida, gratuita y de licencia permisiva, y se dice cuál y por qué en el PR.

**Decisiones tomadas sin Oscar (las más conservadoras y fáciles de deshacer; van a `docs/FINAL-REVIEW.md`):**
- **Dos documentos.** Uno **público** con lo que un tercero puede usar: rutas públicas del catálogo, cotización y solicitud, y las rutas a las que llega una clave de API (8.4) con sus alcances. Otro **completo** (panel y cuenta de cliente incluidos) que solo ve el personal con sesión iniciada.
- **"Try it out" apagado en producción** para el documento completo (no se ejecutan acciones de administración desde la documentación); en el público, solo lecturas.
- La página pública se puede apagar con un flag (`docs.public_api`), encendido en staging y apagado en producción hasta que Oscar lo decida.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 18.1 | Documento OpenAPI generado desde el código y página Swagger UI. | #151 | Alto | Hecha con pendientes |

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
