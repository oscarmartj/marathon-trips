# Fase 17: rediseño de la web pública

**Objetivo:** encargo de Oscar (2026-12-11). La web pública le resulta sosa: debe transmitir superación, reto, aventura e inspiración a correr. Aprobó una maqueta (portada y plantilla de página de carrera) y pide aplicarla a la web real y poner al día todo lo referente al diseño. La maqueta está en `docs/design/phase-17/home.mockup.html` y `race.mockup.html` (HTML de referencia del lienzo de diseño: sirven para leer estructura, textos, colores y tamaños; no son código a copiar ni usan nuestro sistema de componentes).

**Decisiones de Oscar que mandan en toda la fase:**
- **Es una agencia de muchas carreras, no de una.** La portada y los componentes funcionan igual con 3 carreras que con 50; nada se diseña a medida de Polar Circle.
- **La marca no se centra en su figura.** Ni foto ni historia del fundador; la voz es la de la agencia ("A travel agency that thinks like a runner").
- Los colores actuales (noche, lima, rojo) se mantienen; cambia la tipografía de titulares (más contundente) y el uso del color en bloques a todo el ancho.

**Reglas de la fase:** `.claude/rules/web.md` entera: textos por la capa de traducción (en-AU; es-ES donde ya exista la clave), ninguna afirmación de "oficial", acreditación ni "entrada garantizada" sin dato activado, ningún precio calculado en el navegador, páginas públicas estáticas o incrementales con poco JavaScript de cliente, WCAG 2.2 AA, marca solo desde `packages/shared/src/brand/brand.config.ts`, **solo imágenes de marcador: no se descargan fotos**. Las imágenes reales son las que Oscar sube por el panel (15.2); toda sección debe quedar digna sin foto. No se despliega nada. Ningún dato inventado: lo que no exista en la base no se muestra (la sección se omite), nunca se rellena con texto de ejemplo.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 17.1 | Base de diseño: marca, tipografías, componentes, cabecera y pie. | #142 | Medio | Hecha |
| 17.2 | Historia de la carrera: datos, API y panel (cifras del reto, "know before you go", itinerario día a día, color de acento). | #143 | Medio | Hecha |
| 17.3 | Colecciones de carreras: datos, API y panel. | #145 | Medio | Hecha |
| 17.4 | Precio "desde" por paquete, calculado por el motor de precios. | #144 | Alto | Hecha |
| 17.5 | Portada nueva. | #147 | Medio | Hecha |
| 17.6 | Página de carrera nueva. | #148 | Medio | Hecha |
| 17.7 | Resto de la web pública y coherencia del panel con la marca nueva. | #146 | Medio | Hecha |

**Modelo:** 17.4 es de riesgo alto (precios): Opus con esfuerzo alto, plan revisado por un Opus independiente y revisor antes de fusionar. El resto, riesgo medio: Sonnet con esfuerzo medio, plan en `docs/plans/` y verificador; si una tarea media toca permisos o datos personales, pasa también el revisor. Migraciones reservadas para no chocar: 17.2 usa la 0050 y 17.3 la 0051. 17.1, 17.2, 17.3 y 17.4 no dependen entre sí; 17.5 depende de 17.1 y 17.3; 17.6 de 17.1, 17.2 y 17.4; 17.7 de 17.1.

## Criterios de aceptación

- **17.1 (medio; Sonnet; puede añadir como dependencia los paquetes de fuentes autoalojadas, diciendo cuál y por qué en el PR).**
  1. **Marca.** `brand.config.ts` recoge la tipografía de titulares (Archivo Black o equivalente de licencia libre, autoalojada: ninguna petición a servidores de terceros en tiempo de ejecución; la CSP no se relaja) y la de texto, y los tonos que usa la maqueta; `brand.test.ts` comprueba el contraste AA de cada par nuevo (texto sobre noche, sobre lima, sobre rojo, etiquetas pequeñas).
  2. **Componentes** en el sistema de diseño existente (0.6): botón píldora (primario lima, oscuro, contorno claro), antetítulo en mayúsculas, titular de sección, banda de color a todo el ancho, tarjeta de carrera con foto dominante y variante "Coming soon", franja de cifras, tarjeta de día de itinerario, marcador de imagen digno (color y forma, sin foto), chips de colección. Cada uno con prueba de componente y estados de foco visibles.
  3. **Cabecera y pie** nuevos en todas las páginas públicas, con navegación por teclado y menú que se apila en móvil.
  4. Objetivos táctiles de 24 px como mínimo (WCAG 2.5.8), sin desbordes a 320 px de ancho, `prefers-reduced-motion` respetado si se añade movimiento.
  5. Ninguna página pública pierde su carácter estático o incremental; el JavaScript de cliente no crece más de lo que justifique el PR (dar el dato antes y después).
- **17.2 (medio; Sonnet; migración 0050).**
  1. **Datos por carrera:** color de acento (de una lista cerrada de la marca con contraste AA sobre noche), hasta 4 cifras del reto (valor corto y etiqueta), lista "know before you go". **Por edición o paquete:** itinerario día a día (fecha o número de día, título, texto corto, marca de "día de carrera"). Todo opcional; textos localizados como el resto del catálogo.
  2. API de administración con los permisos de catálogo existentes, auditoría y versión optimista; API pública que los devuelve en la página de la carrera. La comprobación de afirmaciones (oficial, acreditación, garantizada) se aplica a estos textos igual que a los de imágenes (15.2).
  3. Panel: secciones en la carrera y en la edición o paquete para editarlos, con vista previa; axe limpio.
  4. Pruebas de API con caminos de fallo (límites, color fuera de lista, afirmación prohibida, permisos) y e2e de edición.
- **17.3 (medio; Sonnet; migración 0051).**
  1. Colecciones de carreras gestionadas en el panel (nombre, slug, descripción corta, orden, publicada o no) y pertenencia de cada carrera a varias; una colección automática "Leaving soon" por fecha de la próxima edición, sin gestión manual.
  2. API pública: lista de colecciones publicadas con al menos una carrera visible, y filtro por colección en el listado de carreras, junto a los filtros existentes (lugar, mes, distancia).
  3. Permisos de catálogo, auditoría, pruebas con caminos de fallo y e2e.
- **17.4 (alto; Opus; reglas de `.claude/rules/pricing.md`).**
  1. El motor de precios, y solo él, calcula por paquete el precio "desde" por persona: la configuración válida más barata con la versión de precios en vigor (ocupación que dé el menor precio por persona, tipo de viajero más barato que el paquete ofrezca al público, sin extras opcionales, con todo componente obligatorio incluido). Regla de redondeo única ya definida; unidades menores enteras con su moneda.
  2. Sin versión en vigor, o sin configuración vendible, no hay precio "desde" (nulo): la web no muestra nada en su lugar.
  3. La API pública lo devuelve con cada paquete y dice a qué corresponde (ocupación y tipo de viajero) para que la web pueda escribir "From $X per person, twin share"; el total del configurador para esa misma configuración coincide exactamente (prueba en tabla: ocupación 1 a 4, acompañantes, obligatorios, promociones no aplicadas, fechas límite de versión).
  4. Se recalcula al publicar o programar una versión y al cambiar lo que lo afecta; la página pública sigue siendo incremental (revalidación), sin cálculo en el navegador.
  5. Pruebas de caminos de fallo y revisor antes de fusionar.
- **17.5 (medio; Sonnet).** Portada según `home.mockup.html`:
  1. Cabecera a pantalla completa que rota entre las carreras destacadas (15.1) con su imagen principal (15.2) y un titular de marca que no nombra destinos; sin carreras destacadas o sin imagen, un bloque de marca digno. La rotación funciona sin JavaScript (primera diapositiva) y con teclado; respeta `prefers-reduced-motion`.
  2. Banda de búsqueda (lugar, mes, distancia) que lleva al listado con esos filtros.
  3. Chips de colecciones (17.3) y rejilla de tarjetas grandes: carreras con paquetes abiertos y, después, carreras "Coming soon" con el aviso por correo existente (5.3). Nada de carreras de ejemplo.
  4. "You run. We handle the rest." en cuatro pasos, la sección "A travel agency that thinks like a runner" con sus cuatro compromisos (sin figura del fundador) y la banda de avisos.
  5. Estática con `revalidate`; e2e y axe; sin desbordes a 320 px.
- **17.6 (medio; Sonnet).** Página de carrera según `race.mockup.html`:
  1. Cabecera con imagen a todo el ancho (o bloque de color de acento si no hay), lugar, fechas y llamada a "Build your trip".
  2. Franja de cifras, "The challenge" con el texto de la guía, "Know before you go", itinerario día a día, galería (15.2) y excursiones del catálogo de la carrera (16.1): cada sección solo si hay datos.
  3. Paquetes de la edición como tarjetas con su precio "desde" (17.4) cuando exista, depósito y estado de venta; ningún precio calculado en el navegador.
  4. El color de acento de la carrera (17.2) tiñe antetítulos, cifras y botón principal manteniendo AA.
  5. Metadatos, JSON-LD e imágenes sociales siguen funcionando (15.2c); e2e y axe.
- **17.7 (medio; Sonnet).**
  1. Listado de carreras (con filtros y colecciones), configurador de paquete, páginas de contenido (About, FAQ, Contact, legales), acceso y área del cliente con los componentes y la tipografía nuevos; ninguna página pública se queda con el aspecto anterior (lista de páginas revisadas en `docs/done/17.7.md`).
  2. Los correos y PDF no cambian de contenido; solo colores o tipografía si salen de la marca y se comprueba que siguen legibles.
  3. El panel de administración sigue legible y con AA tras el cambio de marca (no se rediseña).
  4. `docs/web.md` y cualquier documento de referencia del diseño quedan al día con la marca nueva.
  5. Recorrido e2e completo en verde y axe en cada página tocada.

## Revisión de Oscar

Ver `docs/FINAL-REVIEW.md` (sección de la fase 17): subir fotos reales, rellenar "Race story" e itinerarios, crear colecciones, elegir destacadas y comprobar los precios "desde". Cierre: todos los criterios tienen prueba automática o constancia en `docs/done/17.*.md`; sin tareas `17.fix-N`.
