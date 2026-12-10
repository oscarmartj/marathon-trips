# Web pública y diseño

Documento de referencia.

## Web pública

- **Inicio**, **buscador de carreras** con filtros por distancia, mes, país o continente, rango de precio, tipo de entrada y estado, con los filtros reflejados en la URL.
- **Página de carrera**: guía (recorrido, clima, cómo se consigue dorsal, consejos de viaje), ediciones y paquetes disponibles, y el botón de alerta si aún no hay paquete.
- **Constructor de paquete**: el corredor elige hotel, ocupación, noches, acompañantes y extras, y ve el total, el depósito y el desglose al momento.
- **Checkout**: solo muestra los métodos activos para el país del cliente. Antes de pagar, el cliente acepta las condiciones de reserva, y queda guardada la versión aceptada y la fecha. Si no hay ningún método activo, el flujo termina en solicitud sin cobro.
- **About, FAQ, contacto** y **páginas legales** (términos, privacidad, reclamaciones) con contenido provisional marcado de forma visible como pendiente de revisión legal.
- Consentimiento de marketing separado, con doble confirmación y baja en un clic en cada correo.

Qué he visto en otros operadores y quiero superar: tablas de precio por ocupación que obligan a calcular a mano y saltar a un portal de reservas distinto, avisos de fecha sin confirmar poco visibles, y paquetes agotados sin lista de espera formal. Inspírate en lo que hacen bien, pero no copies textos, diseño ni imágenes de nadie.

## Diseño

Deportivo y enérgico: color vivo, tipografía grande y con carácter, fotografía de carrera en acción, sensación de reto y movimiento. Pensado primero para móvil. Accesible (WCAG 2.2 AA) y rápido: el sitio público debe generarse de forma estática o incremental y cargar ligero.

Nombre de marca: **"Tabiso Run"** (decisión de Óscar, 2026-11-29; antes "Marathon Trips"), definido en un único archivo de configuración junto con colores, tipografías y logotipo (`packages/shared/src/brand/brand.config.ts`). La marca es la de la agencia, no la de una persona: ni foto ni historia del fundador en la web. Usa imágenes de marcador de posición que yo pueda sustituir; no descargues fotos con derechos.

SEO: datos estructurados (Event, Offer, FAQ, Breadcrumb), sitemap, metadatos e imágenes para compartir por página, y `hreflang` preparado.

## Sistema de diseño (tarea 17.1)

Los componentes de la web rediseñada viven en `apps/web/src/components/ui/` (se importan desde `@/components/ui`), con estilos en `ui.css`. Todos son componentes de servidor, sin JavaScript de cliente. Los textos los pasa quien los usa, ya traducidos: ningún componente lleva texto propio. No inventes variantes: si falta una, se añade aquí.

**Marca** (`packages/shared/src/brand/brand.config.ts`): titulares en Archivo Black y texto en Inter Variable, autoalojadas con `@fontsource/archivo-black` y `@fontsource-variable/inter` (licencia OFL 1.1; se importan en `apps/web/src/app/fonts.ts`, la CSP no cambia). Tonos nuevos: `surfaceTint` (banda clara), `inkSoft` (texto de cuerpo), `onNightMuted` (texto secundario sobre noche), `nightRaised` (oscuro elevado) y `hairline` (línea decorativa). `brand.test.ts` comprueba el contraste AA de cada par. Variables CSS: `--color-surface-tint`, `--color-ink-soft`, `--color-on-night-muted`, `--color-night-raised`, `--color-hairline`.

**Color de acento por carrera:** una página puede poner `--tone` en un contenedor (17.6, con colores de una lista cerrada con AA sobre noche) y tiñe los botones `lime`, los antetítulos sobre noche, las cifras y la etiqueta de día de carrera.

| Componente | Props | Variantes y notas |
|---|---|---|
| `Button` | `href` (enlace) o atributos de `<button>`; `variant`; `size` (`md`, `lg`); `className` | `lime` (acción principal sobre fondo oscuro o de color), `dark` (principal sobre claro), `outline-light` (secundaria sobre oscuro), `outline-dark` (secundaria sobre claro). `#ancla` y rutas del sitio (se les pone el idioma); `https://` abre como enlace externo. Objetivo mínimo 44 px. Si varios botones comparten texto, añade el nombre en un `visually-hidden`. `pillClass()` da las clases para algo que no sea `Button`. |
| `Eyebrow` | `children` | Antetítulo en mayúsculas. Es un `<p>`. Rojo sobre claro, lima sobre noche, hereda sobre lima y rojo. |
| `SectionHeading` | `title`, `eyebrow?`, `level` (`2` o `3`), `id?`, `children?` | Antetítulo y titular de sección. El aspecto no depende del nivel. |
| `Band` | `tone` (`surface`, `tint`, `night`, `lime`, `red`), `size` (`md`, `sm`), `id?`, `labelledBy?`, `className?` | Banda a todo el ancho con el contenido en `.container`. Fija el color de texto, de enlaces y del anillo de foco (lima sobre noche y rojo, azul sobre lima y tinte). Los hijos no necesitan tono. |
| `RaceTile` | `name`, `href`, `ctaLabel`, `eyebrow?`, `subtitle?`, `media?`, `variant` (`open`, `coming-soon`), `headingLevel` (`2`, `3`) | Tarjeta de carrera con foto dominante. `open`: acción lima. `coming-soon`: acción de contorno, foto atenuada; `href` suele ser `#alerts`. Sin `media` muestra `ArtPlaceholder`. Un solo enlace (la acción, con el nombre oculto para lectores de pantalla). Sin `eyebrow` ni `subtitle` si no hay dato: nunca texto de ejemplo. |
| `StatStrip` | `stats: {value, label}[]` | Hasta 4 cifras en una `<dl>`; no pinta nada si está vacío. |
| `DayCard` | `label`, `title`, `text?`, `raceDay?`, `headingLevel` (`3`, `4`) | Día del itinerario; `raceDay` lo pone oscuro con etiqueta lima (dilo también con palabras). |
| `CardGrid` | `min` (`sm` días, `md` galería y paquetes, `lg` tarjetas de carrera), `ordered?`, `label?` | Rejilla como lista real: cada hijo es un `<li>`. Una columna a 320 px sin desbordes. |
| `ArtPlaceholder` | `ratio` (`4:3`, `16:9`, `5:4`, `1:1`), `seed?`, `tone` (`night`, `tint`) | Marcador sin foto, solo color y forma, tres composiciones elegidas por `seed` (siempre la misma para una carrera). Decorativo (`aria-hidden`). |
| `CollectionChips` | `items: {label, href, current?}[]`, `label` | Navegación de enlaces con `aria-current` en la actual; no pinta nada sin elementos. |

**Cabecera y pie** (`site-header.tsx`, `site-footer.tsx`): logo, menú del gestor de contenidos (enlaces propios si no hay), botón oscuro "Find a race" y selector de idioma. Por debajo de 48 rem el menú se apila como lista de enlaces, sin JavaScript ni botón. El pie muestra marca y lema, los grupos Company y Legal y la línea de derechos.

**Reglas comunes:** el anillo de foco global (`:focus-visible`) se ve en todos; nada se queda por debajo de 44 px de alto; `prefers-reduced-motion` desactiva la única transición (de color); los componentes antiguos (`.btn`, `.card`, `RaceCard`) siguen hasta que 17.5 y 17.6 dejen de usarlos (ver "Resto de la web pública").

### Portada (17.5)

`app/[locale]/page.tsx` monta, de arriba abajo: cabecera a pantalla completa (`components/home/hero.tsx`), banda de búsqueda (`search-band.tsx`), chips de colecciones y rejilla de `RaceTile` (`home-sections.tsx`), los cuatro pasos, "A travel agency that thinks like a runner" y la banda de avisos. Datos en `lib/home.ts` (`loadHome`); cada parte se lee por separado y la que falla se omite. Sin componentes de cliente.

- **Cabecera:** titular fijo de la agencia (no nombra destinos). Las carreras destacadas elegidas por el propietario (nunca la lista automática) ponen su imagen principal (recorte `hero`) o el arte de marca, y un pie con enlace a la carrera. Sin carrera destacada: una diapositiva de marca. Rota con animaciones CSS (7 s por diapositiva, 2 a 5); los botones de diapositiva son radios y "Pause slideshow" es una casilla: `:has()` los lee y detienen la rotación. Foco dentro de la cabecera o puntero sobre el pie también la detienen; con `prefers-reduced-motion` no hay animación y se ve la primera.
- **Rejilla:** destacadas (o, sin ninguna, las primeras 12 próximas); con paquete abierto primero, "Coming soon" después. Una carrera cuyo detalle no se puede leer no declara estado. "Coming soon" enlaza a la página de la carrera (`#alert-heading`), donde está el formulario de aviso (5.3).
- **Revalidación:** `revalidate = 60`; el panel llama a la ruta de purga existente (`/admin/races/featured/refresh`) tras cada cambio de colecciones, y esa ruta caduca también la etiqueta `race-collections`.


## Resto de la web pública (tarea 17.7)

Todas las páginas públicas salvo el cuerpo de la portada (17.5) y de la página de carrera (17.6) usan el sistema de arriba.

- **`PageHeader`** es el bloque de noche que abre cada página (un `h1` en Archivo Black, introducción en tono apagado, `eyebrow` opcional). Lo usan contenido, listado, acceso, área del cliente, checkout, pagos y estados de error, así que todas cambian a la vez. El espacio bajo él lo da `.page-hero + .container`.
- **Listado de carreras** (`/races`): filtros en una banda tinte (formulario GET, sin JavaScript) y resultados como `RaceTile` dentro de `CardGrid` (`RaceTileCard`, en `components/catalogue/`). Las insignias de afirmación y el aviso de fecha sin confirmar entran por el nuevo hueco `extra` de `RaceTile`: solo lo que la API informa. El listado no muestra precio. `CollectionChips` filtra por colección (`?collection=<slug>`, API de 17.3); con una activa, su nombre y descripción encabezan la página.
- **Constructor** (`/races/[slug]/build`): cuerpo en banda tinte; la lógica y el cálculo siguen en la API. Solo cambian clases y CSS.
- **Contenido** (About, Contacto, legales, páginas del gestor, FAQ): `PageHeader` y cuerpo en columna legible; FAQ con `SectionHeading` y tarjetas `card--text`.
- **404** (`not-found.tsx`, `global-not-found.tsx`): botones "Home" y "Find a race". **Mensajes** (`.notice`) y formularios toman el radio y el peso de la marca.
- **Clases antiguas con nueva apariencia** (siguen existiendo y las usan portada, carrera y panel): `.btn` (píldora oscura; `.btn--accent` lima), `.card`, `.notice`, `.panel`, `.chips`, campos y `fieldset`. Para el cierre de fase: borrar `RaceCard`, `.race-card`, `.hero*`, `.grid--2/3` y `.finder` cuando 17.5 y 17.6 estén fusionadas, y pasar los `.btn` de la web pública a `Button`.
- **Correos y PDF**: correos de solo texto y PDF con solo el nombre de la marca; no llevan colores ni tipografías, y no cambian. El panel de administración no se rediseña: comparte `.btn`, `.card` y los campos y se revisa con axe en los e2e.
