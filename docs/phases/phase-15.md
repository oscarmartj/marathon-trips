# Fase 15: portada y material de las carreras

**Objetivo:** encargo de Oscar (2026-12-05): que él elija qué carreras salen destacadas en la portada y, después, poder subir imágenes y material audiovisual de cada carrera.

**Reglas de la fase:** no se despliega nada, no se crean cuentas, no se usan claves reales. Sin precios ni pagos. Placeholders en la web: no se descargan fotos.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 15.1 | Carreras destacadas en la portada, elegidas por el propietario. | | Medio | En curso |
| 15.2 | Imágenes y material audiovisual de las carreras (Race images and audiovisual material). | | Alto | Pendiente, solo plan |

**Modelo:** 15.1 es de riesgo medio: Sonnet con esfuerzo medio, plan en `docs/plans/15.1-featured-races.md`, verificador antes de fusionar. 15.2 solo tiene plan por ahora y depende de 15.1.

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
- **15.2 (riesgo alto; Opus; solo plan).** Imágenes y material audiovisual por carrera, subidos desde el panel y mostrados en la web. Se detalla en su propio plan cuando 15.1 esté fusionada; no se construye en esta fase hasta entonces.

## Revisión de Oscar

1. Elegir las carreras destacadas en el panel y comprobar la portada en un servidor real (la purga de caché solo se ha probado contra el servidor local).
