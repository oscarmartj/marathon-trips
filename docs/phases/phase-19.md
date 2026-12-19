# Fase 19: panel de administración para una sola persona

**Objetivo:** encargo de Oscar (2026-12-17): "el dashboard de administrador es muy complejo para su uso". Auditoría con tres agentes (navegación, tareas de principio a fin sobre la aplicación en marcha y pantallas) y rediseño a partir de ella. Informes en `docs/research/admin-audit/` (`A-navigation.md`, `B-flows.md`, `C-screens.md`); cada tarea cita sus hallazgos.

**Lo que midió la auditoría:** 31 enlaces en una sola lista; poner una carrera a la venta cuesta 5 pantallas, 36 clics y 28 campos, y el paquete dice "Open for booking" con la página pública en 404; una transferencia bancaria no se puede registrar porque no hay pantalla para los datos del banco; el buscador solo encuentra tareas; borrar no pide confirmación.

**Reglas de la fase:** no se despliega nada. Es un rediseño del panel: no se pierde ninguna pantalla ni capacidad, y ningún permiso, validación, puerta de `requiresStepUp`/`alwaysFreshStepUp`, máquina de estados ni regla de dinero cambia. Los precios y los importes los calcula solo la API; el navegador muestra lo que devuelve. Todo el texto por la capa de traducción (`en-AU.admin.json`, inglés australiano). Marca solo desde `brand.config.ts`. WCAG 2.2 AA. Ninguna afirmación de acreditación nueva. Lo que se oculta tras "Advanced" sigue alcanzable y con sus pruebas. Las pruebas e2e que cambien de selector se adaptan a la interfaz nueva sin quitar comprobaciones.

**Decisiones tomadas sin Oscar (conservadoras y fáciles de deshacer; van a `docs/FINAL-REVIEW.md`):**
- Menú de 7 grupos por trabajo del dueño: Today, Trips, Bookings & customers, Money, Website, Settings, Advanced (plegado). Las rutas no cambian de URL.
- Los valores por defecto (un cupo por distancia y por tipo de habitación, ocupación por tipo de habitación, borrador de precios copiado de los vigentes) se aplican en la web llamando a los endpoints de siempre; la API no adivina nada.
- El asistente "New trip" termina en la lista de comprobación; "Go live" ejecuta las transiciones existentes en orden y se detiene en la primera negativa.

| # | Tarea | PR | Riesgo | Depende de | Estado |
|---|---|---|---|---|---|
| 19.1 | Kit del panel y armazón: menú agrupado, cabecera con migas y nombre del registro, confirmación al borrar, etiquetas de estado. | #159 | Medio | | Hecha |
| 19.2 | Arreglos encontrados por la auditoría (lista de 10 fallos de `B-flows.md`, salvo los que cubren 19.3 y 19.4). | #157 | Medio | | Hecha |
| 19.3 | Buscador global arriba: clientes, reservas, carreras y paquetes, sin distinguir acentos, con enlaces. | #163 | Alto | 19.1 | Hecha |
| 19.4 | Datos bancarios y PayID en la configuración de transferencia; enlace desde la reserva. | #158 | Alto | | Hecha |
| 19.fix-2 | Datos bancarios: notas menores del revisor de 19.4. | #161 | Medio | 19.4 | Hecha |
| 19.fix-3 | Guardia de peticiones: notas menores del revisor de 19.1. | #162 | Medio | 19.1 | Hecha |
| 19.5 | Lista "What's left before this trip is on sale" (`GET /admin/catalogue/editions/:id/go-live`, solo lectura) y texto veraz de "Open for booking". | #164 | Alto | 19.1 | Hecha |
| 19.6 | Editor de paquete: una acción principal, extra y hotel creados en el sitio con su precio, precios con "cambios sin publicar", avanzado plegado. | #167 | Alto | 19.1 | Hecha |
| 19.7 | Ficha de reserva que responde quién, qué y cuánto se debe; ficha de cliente. | #166 | Alto | 19.1 | Hecha |
| 19.8 | Portada "Needs you", página de carrera con pestañas, listas con la acción principal arriba, glosario de textos. | #169 | Medio | 19.1, 19.5 | Hecha |
| 19.9 | Asistente "New trip" de 6 pasos sobre los endpoints existentes. | #170 | Alto | 19.5, 19.6 | Hecha |
| 19.fix-1 | El reproductor de vídeo de la carrera conserva el foco del teclado (el e2e de `race-media` fallaba de forma intermitente en CI). | #160 | Medio | | Hecha |
| 19.fix-5 | Reserva y cliente: notas menores del revisor de 19.7; restos del buscador; e2e de catálogo estable. | #168 | Alto | 19.7 | Hecha |
| 19.fix-7 | Portada y Payment checks: notas menores del revisor de 19.8. | #172 | Medio | 19.8 | Hecha |
| 19.fix-8 | Correos con problemas: notas menores del revisor de 19.fix-7. | #173 | Medio | 19.fix-7 | Hecha |
| 19.fix-4 | Buscador: notas menores del revisor de 19.3. | #165 | Alto | 19.3 | Hecha |
| 19.fix-6 | Asistente "New trip": notas menores del revisor de 19.9. | #171 | Alto | 19.9 | Hecha |
| 19.fix-9 | Trampa del precio de acompañante (`D-after.md`, grave 1): lo que muestra la casilla es lo que se guarda, el aviso dice qué precio falta y "Go live" lleva a ese precio. | #177 | Alto | 19.close | Hecha |
| 19.fix-10 | "Add a distance" en la carrera: nombre y longitud siguen al tipo (`D-after.md`, grave 2). | #176 | Medio | 19.close | Hecha |
| 19.close | Cierre de fase 19: medición repetida de los siete flujos (`docs/research/admin-audit/D-after.md`) y documentos de cierre. | #174 | Bajo | todas | Hecha |

**Plan de la fase:** #156.

**Modelo:** riesgo medio, Sonnet con esfuerzo medio y plan en `docs/plans/`; riesgo alto (pagos, precios, permisos, datos personales), Opus con esfuerzo alto, plan revisado por un Opus independiente antes del código y revisor antes de fusionar.

## Criterios de aceptación

### 19.1 Kit y armazón (A: F1–F5, F8, F9; C: 1, 3, 4, 6)
- Un solo origen de datos del menú con 7 grupos; "Advanced" plegado por defecto; el grupo de la página actual abierto y el enlace marcado con `aria-current`. Menú fijo al hacer scroll; en móvil, plegado tras un botón y debajo del `h1` en el orden del documento.
- El menú no muestra enlaces a los que la sesión no puede entrar ni a módulos con el flag apagado (hoy dan "Something went wrong"); la ruta directa sigue protegida por la API como hasta ahora. Prueba con un rol sin permisos y con un módulo apagado.
- Las 31 rutas del menú actual y las 18 solo enlazadas siguen alcanzables: prueba que recorre el mapa de `A-navigation.md` y falla si falta una.
- `PageHeader` común: migas (Race › Edition › Package), `h1` con el nombre del registro, una línea de propósito, etiqueta de estado y una sola acción principal. Aplicado a todas las fichas con enlace de vuelta.
- Kit en `apps/web/src/components/admin/kit/`: `PageHeader`, `SectionCard`, `FormField`, `StatusBadge`, `ConfirmDialog` (el de `race-media`, movido), `Toast`, `EmptyState`. Sin mayúsculas forzadas en títulos.
- Toda acción destructiva del panel pasa por `ConfirmDialog` y se ve como botón de peligro. Prueba que enumera los usos de `ActionButton danger` y falla si alguno llama a la API sin confirmar. La confirmación no sustituye al código del autenticador donde ya se pide.
- Settings deja de mostrar el texto de página provisional y enlaza Team, Custom fields, Languages, My account y Payment gateways.

### 19.2 Arreglos (B: fallos 1, 3, 5, 6, 7, 8, 9, 10 y la purga de páginas)
- Race guides carga y permite crear una guía con más de 50 carreras (búsqueda o paginación; sin subir el máximo de la API).
- Guardar la historia y después "Use as main image" no da 409 con un solo usuario; un cambio real de otra sesión sigue dando 409. Prueba de las dos cosas.
- La ayuda del estado de la edición dice lo que ve el visitante en cada estado. El aviso "No hotel is set up in {city}" desaparece al enlazar un hotel. La pista del país del hotel es la suya. Fechas del panel en la zona horaria del negocio y un solo formato.
- Una búsqueda escrita en Bookings busca en todos los estados.
- Publicar la carrera o anunciar la edición purga la página pública de la carrera y el listado; prueba e2e: visible sin esperar al `revalidate`.

### 19.3 Buscador global (A: F6; B: 7; C: 5)
- Campo de búsqueda en la cabecera del panel, con atajo de teclado y resultados agrupados por tipo, cada uno con enlace a su ficha.
- Encuentra clientes (nombre, correo), reservas (referencia), carreras y paquetes, sin distinguir acentos ni mayúsculas ("Fernandez" encuentra "Fernández").
- Cada tipo de resultado exige el permiso de lectura de ese módulo; quien no lo tiene no recibe ni el recuento. Pruebas por permiso. Los términos de búsqueda no se escriben en registros. Límite de peticiones como el resto del panel.
- Si hace falta una extensión o un índice, migración 0052 como `mt_owner`, con prueba de convenciones.

### 19.4 Datos bancarios (B: 1; fallo 2)
- En la configuración de "Bank transfer (manual)", formulario de titular, BSB, número de cuenta y PayID que llama al `PUT /admin/payments/methods/:method` existente con sus permisos y su código de autenticador; después repite la prueba de conexión y la cuenta puede activarse.
- Los datos se muestran enmascarados tras guardar, no se escriben en registros ni en el rastro de auditoría en claro, y se validan en la API (formato de BSB y de PayID).
- En la reserva, "No account is set up to receive bank transfers yet" enlaza a esa pantalla; con la cuenta activa, una transferencia se puede registrar de principio a fin (e2e) y queda en el libro mayor con su clave de idempotencia.
- Pruebas de fallo: sin permiso, formato inválido, reintento.

### 19.5 Lista de salida a la venta (B: 2, 3 y sección b)
- `GET /admin/catalogue/editions/:id/go-live`, solo lectura: estado de la carrera y de la edición, términos publicados, cobertura de pago para la moneda (del servicio de cobertura existente) y, por paquete, la preparación actual más `pricesDraftDiffers`. Permiso de lectura del catálogo; los datos de pagos solo si la sesión puede leerlos. Documentado en el OpenAPI completo.
- En la edición y en el paquete, la lista de 12 líneas de `B-flows.md`, cada una con ✓, "To do" o "Blocked" y un botón que lo hace o lleva al sitio.
- "Prices" muestra "changes not published" cuando el borrador difiere. El texto de "Open for booking" dice lo que ve el visitante ("Hidden: the race is still a draft") y no afirma que está en la web si no lo está.
- Abrir un paquete conserva su puerta de preparación en el servidor. Pruebas de cada línea en sus tres estados.

### 19.6 Editor de paquete (B: 3, 4, 5, 12 y tabla c; C: 2)
- Una acción principal visible siempre ("Open for booking" o "Publish changes") en una barra fija; "Duplicate" en un menú "More".
- "New extra" en el paso de extras: nombre, tipo y precio en una fila; crea el extra en la carrera, lo enlaza al paquete y guarda su precio en el borrador. La página de la carrera muestra el precio de cada extra por paquete.
- "New hotel in {city}" en el paso de hoteles, con ciudad y país de la carrera. La lista de hoteles pasa a tabla de lectura con "Edit".
- Una sola rejilla de precios (habitación × personas, inscripción, acompañante, extras); barra "You have N unpublished price changes: Publish / Discard"; el borrador nuevo parte de los precios vigentes y se llama por su fecha. El historial y los precios programados, en "Advanced".
- Cupos creados en el mismo paso con "Places available"; ocupación por defecto según el tipo de habitación; reglas de reserva plegadas con sus valores por defecto. Todo sigue editable.
- Nada se calcula en el navegador: la vista previa usa el motor de precios. Pruebas de conflicto de versión (lo de 16.3 sigue valiendo) y e2e de crear extra y hotel sin salir de la página.

### 19.7 Reserva y cliente (B: 6)
- Tarjeta de resumen arriba: viaje, habitación y ocupación, viajeros por nombre y tipo, extras, desglose del precio de la instantánea de la reserva, "Paid · Balance due {fecha}" de la API y la siguiente acción.
- Cancel, Refunds y Changes bajo "More actions", con la misma máquina de estados y los mismos permisos. Una línea "If cancelled today: keep X, refund Y" de la cotización de la API.
- Los correos del cliente muestran asunto y estado. Los datos personales solo con el permiso de lectura de clientes, como hoy.

### 19.8 Portada, carrera y textos (A: F7, F10, F12–F14; B: 11, 12; C: glosario)
- Portada "Needs you": una lista de acciones de una línea con recuento y enlace, de todas las fuentes (reservas por aprobar, pagos, reclamaciones, fechas límite, bloqueos de salida a la venta de 19.5, cambios de precio sin publicar). Las secciones vacías no se muestran; sin nada pendiente, pasos de puesta en marcha.
- Money › Overview reúne dinero de clientes y resultados por viaje.
- Carrera con pestañas: Overview · Editions & packages · Race page (historia, imágenes, itinerario por edición, guía, "Preview race page") · Claims · Advanced. "New race" arriba en la lista.
- Glosario de `C-screens.md` aplicado en `en-AU.admin.json`; ningún identificador interno a la vista; tablas de más de 8 columnas reducidas con el resto en el detalle.

### 19.9 Asistente "New trip" (B: sección b)
- Seis pasos (Race, Stay, Entries and rooms, Extras, Prices and deposit, Review and go live) con los valores por defecto de `B-flows.md`, sobre los endpoints listados allí; se puede dejar a medias y retomar desde la lista de 19.5.
- "Go live" ejecuta en orden publicar precios, publicar carrera, anunciar edición y abrir paquete, informa de cada resultado y se detiene en la primera negativa con el mensaje de la API. Reintentar no duplica nada.
- e2e: de cero a página pública visible con menos de la mitad de clics que la medición de la auditoría (36).

### 19.fix-9 Trampa del precio de acompañante (D-after: grave 1; F1-13 a F1-17, F1m-14 a F1m-16)
Riesgo alto: toca la entrada de precios. Plan en `docs/plans/` revisado por un Opus independiente antes del código; revisor antes de fusionar. No cambia la API de precios, ningún cálculo ni ninguna validación: la web sigue enviando importes enteros en unidades menores y mostrando lo que devuelve la API.
- **Lo que muestra la casilla es lo que se guarda.** El precio de acompañante (supporter, no corre) ya no enseña "0.00" sin estar guardado. Opción preferida: la casilla viene rellena con el 0 sugerido, con el texto visible "Free for supporters unless you change it", y se guarda junto con el resto del paso del asistente y de la rejilla del paquete al guardar. Alternativa si el plan demuestra que algo exige confirmación explícita: casilla vacía con el 0 como sugerencia y un botón de verdad ("Use A$0.00"), nunca un texto que parece botón. Ningún precio se guarda sin que el dueño lo haya visto y pueda cambiarlo. El plan elige y lo justifica; el revisor decide.
- El resumen dice **cuáles** faltan ("Still to price: Supporter (not racing)"), y singular y plural correctos ("1 price is still missing", no "1 prices are").
- El diálogo de "Go live" y la lista de comprobación, si falta algún precio, nombran los que faltan y su botón lleva a esa fila de la rejilla (con el foco puesto), en vez de quedar solo desactivado.
- Pruebas: el recorrido del asistente tecleando solo los precios reales llega a "Go live" sin clics extra (el e2e de 19.9 sigue en 12 clics o menos); lo mostrado es lo guardado (prueba de componente y comprobación contra la API tras guardar); camino de fallo: si la API rechaza un precio, se ve el error en su fila y el paso no avanza; ocupación 1 a 4 con y sin acompañante.
- Textos nuevos solo en `en-AU.admin.json`. Importes siempre enteros en unidades menores con su moneda; nada se calcula en el navegador.

### 19.fix-10 "Add a distance" en la carrera (D-after: grave 2; F1m-05)
- El formulario de la página de la carrera usa los mismos `distanceDefaults` que el asistente: al elegir el tipo (maratón, media maratón, 10 K, 5 K, otro) el nombre y la longitud en metros se rellenan solos y siguen al tipo mientras el dueño no los haya editado a mano.
- Para un tipo sin longitud fija ("Other"), la longitud no tiene valor por defecto y es obligatoria; ya no se queda en 42195.
- Aviso sin bloqueo cuando la longitud se aparta de la habitual del tipo ("A half marathon is usually about 21.1 km"); el dueño puede guardar igualmente.
- Pruebas: tabla por tipo (nombre y metros esperados), edición manual que deja de seguir al tipo, "Other" sin longitud no se guarda, aviso presente y ausente; e2e: una media maratón añadida desde la carrera se guarda con 21.097 km.
- Sin cambios en la API ni en el esquema. Texto solo en `en-AU.admin.json`.

### 19.close
- `docs/STATE.md`, `docs/decisions.md`, `docs/FINAL-REVIEW.md` y `docs/BLOCKED.md` al día; medición repetida de los siete flujos de la auditoría, con la tabla de antes y después.

## Huecos conocidos (cierre, 2026-12-19)

Medido de nuevo sobre la aplicación en marcha (`docs/research/admin-audit/D-after.md`): de los 12 puntos de fricción, 8 resueltos y 4 a medias (precios, hoteles, contenido de la carrera, forma de página); los 10 fallos, resueltos. Queda:
- **Trampa del precio de acompañante** (nueva): la casilla muestra "0.00" sin estar guardada, "Keep A$0.00" parece texto, "N to fill in" no dice cuál falta y "Go live now" queda desactivado. Le pasa a todo dueño nuevo, en el asistente y en el paquete. *(Resuelta en 19.fix-9, #177; queda una noche extra a 0 que se pinta "0.00", ver `docs/FINAL-REVIEW.md`.)*
- **"Add a distance" en la carrera** deja 42195 m para cualquier tipo: una media maratón quedó guardada con 42,195 km. *(Resuelta en 19.fix-10, #176; las distancias ya guardadas no se corrigen solas.)*
- Páginas de pasarela con texto de desarrollador (dirección de webhook "regístrala en el proveedor" también en la transferencia manual); "customers cannot book" en Today frente a "Travellers can book it" en la lista.
- La guía de la carrera sigue en otra pantalla y su selector muestra direcciones web; dos versiones de precio con el mismo nombre en un día; página del paquete de 6.605 px y reglas de precio con 52 campos.
- Límites anotados por los hilos: dos pestañas pueden crear dos cupos con la misma etiqueta; sin índice trigram para la búsqueda; la comprobación de cambios de precio de la portada mira los 20 paquetes más recientes; tablas con columnas generadas siguen anchas; correos fallidos sin reintentar ni descartar.
