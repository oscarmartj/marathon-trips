# Fase 16: panel de paquetes más fácil y extras propios de cada carrera

**Objetivo:** encargo de Oscar (2026-12-08). Montar los paquetes de Polar Circle Marathon 2027 en el panel fue lento y poco intuitivo: un paquete se configura en cuatro páginas, lo que falta se descubre al fallar, el stock es frágil, los precios están lejos de lo que se paga y los extras se repiten paquete a paquete. Además, cada carrera debe tener su propio catálogo de extras, excursiones y experiencias. Decisión de Oscar: los hoteles siguen siendo una ficha compartida (nombre, dirección, fotos), pero el panel ofrece solo los de la ciudad de la carrera; habitaciones, stock y precios siguen siendo de cada edición o paquete.

**Reglas de la fase:** no se despliega nada, no se crean cuentas, no se usan claves reales. Las reglas de `.claude/rules/pricing.md` se cumplen: el motor de precios sigue siendo el único sitio donde se calcula un total, las versiones de precios y su publicación no cambian de semántica, y las reservas existentes conservan su instantánea. Ningún dato existente se pierde: lo que se mueva de sitio se migra con una migración probada.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 16.1a | Catálogo de extras por carrera: datos, migración de los extras de paquete actuales y API. | #135 | Arquitectura | Hecha (pendiente de revisión) |
| 16.1b | Catálogo de extras en el panel: sección en la carrera y selección en el paquete. | #137 | Medio | En revisión |
| 16.2 | Stock fácil y seguro: tipo que no se reinicia, cambiar tipo o borrar un stock sin uso, stock de habitación por defecto el del hotel y creación guiada del stock al añadir hotel o distancia. | #134 | Medio | En revisión |
| 16.3 | Montaje del paquete por pasos: lista de lo que falta (API), precios junto a lo que se paga dentro del borrador, nombres claros de tipos de viajero y textos de estado correctos. | PR 16.3 | Alto | En revisión |
| 16.4 | Duplicar un paquete en la misma edición. | #136 | Medio | En revisión |
| 16.5 | Hoteles de la ciudad de la carrera en el selector y nombre del hotel en las habitaciones de la web pública. | | Bajo | En revisión (PR 16.5) |

**Modelo:** 16.1a arquitectura y 16.3 alto: Opus con esfuerzo alto, plan revisado antes del código y revisor antes de fusionar. 16.1b, 16.2 y 16.4 medio y 16.5 bajo: Sonnet con esfuerzo medio. 16.1a, 16.2 y 16.5 pueden ir en paralelo; 16.1b y 16.4 dependen de 16.1a; 16.3 depende de 16.1b y 16.2.

## Criterios de aceptación

- **16.1a (arquitectura; Opus; migración nueva).**
  1. **Datos.** Un catálogo de extras por carrera (nombre, tipo: excursión, experiencia u otro; descripción; cobro por persona o por reserva; a quién se ofrece; archivado). Un paquete ofrece extras eligiéndolos del catálogo de su carrera; no puede ofrecer un extra de otra carrera (restricción en la base y en la API).
  2. **Migración.** Cada extra de paquete existente pasa al catálogo de su carrera; los extras con el mismo nombre, tipo y cobro dentro de la misma carrera se funden en uno. Las ofertas de los paquetes, los precios de las versiones (borrador y publicadas) y las líneas de reservas existentes siguen apuntando a lo mismo: ningún total cambia. Prueba de migración con datos que imitan Polar Circle 2027 (cuatro paquetes con las mismas cuatro excursiones → cuatro entradas de catálogo).
  3. **Precios.** El precio de cada extra sigue en la versión de precios del paquete; el motor de precios da los mismos totales antes y después (pruebas en tabla).
  4. **API.** CRUD del catálogo en la carrera (permiso `catalogue.race.manage` o el que ya use la carrera, auditoría, versión optimista); ofrecer y retirar un extra en un paquete; archivar un extra del catálogo en uso no rompe paquetes ni reservas. Copiar una edición conserva las ofertas.
  5. **Constancia.** `docs/done/16.1a.md`; filas 16.x en `docs/autonomous.md`.
- **16.1b (medio; Sonnet).**
  1. Sección "Extras and experiences" en la página de la carrera: crear, editar, archivar, con todos los campos y textos en `en-AU`.
  2. En el paquete, "Extras": lista del catálogo de la carrera con casillas para ofrecer o retirar; enlace para crear uno nuevo en el catálogo sin perder el sitio.
  3. axe limpio y e2e: crear dos extras en la carrera, ofrecerlos en dos paquetes, verlos en el configurador público.
- **16.2 (medio; Sonnet).**
  1. El formulario de nuevo stock conserva el tipo elegido tras añadir (prueba de componente y e2e).
  2. Un stock sin movimientos ni referencias (paquete, habitación, distancia, reserva) se puede borrar o cambiar de tipo; con uso, la API lo rechaza con un código claro y el panel lo explica. Auditoría.
  3. Al añadir una habitación, el stock por defecto es el del hotel (por nombre o por hotel enlazado); si no existe, el panel ofrece crearlo en el mismo paso ("Rooms - <hotel>", tipo Rooms, capacidad indicada).
  4. Igual al añadir una distancia al paquete: ofrece crear "<distancia> entries" si no hay stock de dorsales de esa distancia.
- **16.3 (alto; Opus; reglas de precios).**
  1. **Lista de lo que falta.** `GET /admin/packages/:id/readiness` devuelve qué falta para abrir (precios publicados completos, depósito, al menos un hotel con habitación, stock con capacidad, quién puede reservar, dorsales si el paquete los incluye). La regla es la misma que aplica la API al abrir (una sola función compartida; prueba de que no divergen).
  2. **Página por pasos.** La página del paquete se ordena en pasos (Datos, Dorsales, Hoteles y habitaciones, Extras, Precios, Depósito, Publicar), cada uno marcado como hecho o pendiente según la API; "Open for booking" desactivado con la lista de lo que falta.
  3. **Precios junto a lo que se paga.** Al lado de cada habitación, dorsal y extra se puede poner su precio; se guarda en el borrador de la versión de precios (crea uno si no hay) por la API existente. Publicar sigue siendo una acción explícita y auditada, igual que hoy. El navegador nunca calcula totales; la vista previa usa el motor.
  4. **Tipos de viajero.** Etiquetas claras en panel y web ("Runner, race entry included", "Runner, travel only (has own entry)", "Supporter (not racing)") con ayuda corta; el precio de acompañante se propone a 0 y Oscar lo confirma (no se guarda solo).
  5. **Textos de estado.** El texto bajo "Sale status" describe el estado real (no dice "A draft package is hidden" cuando está abierto).
  6. Pruebas en tabla de la lista de lo que falta, componentes, axe y e2e de montar un paquete de cero hasta abrirlo sin salir de su página.
- **16.4 (medio; Sonnet).**
  1. "Duplicate package" en el paquete: copia como borrador, en la misma edición o en otra de la misma carrera, con detalles, incluido y no incluido, dorsales, hoteles, habitaciones, ofertas de extras, depósito y quién puede reservar; la versión de precios se copia como borrador nuevo; nunca se copian reservas ni estado de venta.
  2. Slug nuevo único; auditoría; pruebas de API y e2e.
- **16.5 (bajo; Sonnet).**
  1. Al añadir un hotel a un paquete, el selector muestra primero (o solo, con opción "show all") los hoteles del país y ciudad de la carrera.
  2. En el configurador público, cada habitación se muestra con su hotel ("Old Camp - Ulo Wing: Double or twin room"), en el selector y en el desglose.
  3. Pruebas de componente y e2e.
