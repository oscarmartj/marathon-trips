# Fase 20: pagar dentro de la web y conectar pasarelas desde el panel

**Objetivo:** encargo de Oscar (2026-12-20, "las dos cosas"). (A) **El cliente paga sin salir de la web.** Hoy Stripe, PayPal y Airwallex mandan al cliente a la página del proveedor; Pin y eWAY ya usan una página nuestra con campos alojados (`/pay/card/…`, `/pay/secure-fields/…`). (B) **Conectar una pasarela desde el panel** de forma que una persona sola lo entienda y vea de un vistazo si ya se puede cobrar y con qué. Ya existen la cuenta de pasarela (4.1), el asistente de conexión (13.1) y el pago contra el simulador (3.5); esta fase no los rehace.

**Lo que ya está y no se toca:** libro de pagos, reparto, reembolsos, disputas, conciliación, enrutado, recibos, plan de pagos y enlaces de pago. El flujo con redirección a la página del proveedor sigue existiendo y es el respaldo.

**Reglas de la fase (además de `.claude/rules/payments.md` y `.claude/rules/web.md`):**
- Todo contra el simulador y contra pasarelas falsas. Sin modo real, sin claves reales, sin cuentas externas, sin automatizar altas, condiciones ni verificaciones de dominio. `CHECK (mode = 'test')` sigue; un adaptador que no es `verified` no pasa a real; ninguna tarea de la fase quita el `CHECK` ni añade un camino que lo rodee.
- Los datos de tarjeta no pasan por nuestros servidores, ni en cuerpos, ni en registros, ni en el almacenamiento del navegador: solo campos o iframes del proveedor, con su script cargado desde el origen del proveedor (no se autoaloja un script de pago).
- El importe sale siempre de la API. El navegador muestra lo que devuelve y no suma, redondea ni convierte. Sin recargo por método.
- La CSP se amplía **solo en la ruta de pago nueva** y **solo con los orígenes de la pasarela de esa sesión**. El resto de páginas conserva `frame-src 'none'`; la página de tarjeta de Pin y la de eWAY no admiten orígenes de la otra ni de esta.
- Quien no pueda cargar el componente (script bloqueado, sin JavaScript, navegador antiguo) siempre tiene un camino: la página alojada del proveedor o la transferencia.
- El secreto que el proveedor entrega al navegador de un cliente (p. ej. el `client_secret` de Stripe) no se escribe en registros, auditoría, libro de pagos ni eventos crudos, y se sirve con `Cache-Control: no-store`.
- Textos por la capa de traducción (`en-AU.json` en la web pública, `en-AU.admin.json` en el panel), inglés australiano. Ninguna afirmación de acreditación, "operador oficial" ni "entrada garantizada". Marca solo desde `brand.config.ts`.
- Sin dependencias nuevas salvo que el plan de la tarea lo justifique (preferir `loadScriptOnce` de `lib/card-page.ts`). Sin migración salvo que el plan lo justifique y lo revise un Opus independiente.
- Apple Pay y Google Pay en una página nuestra exigen verificar el dominio con el proveedor: es un paso de Oscar fuera del repositorio. Hasta entonces la web no los anuncia.

**Decisiones tomadas sin Oscar (conservadoras y fáciles de deshacer; van a `docs/FINAL-REVIEW.md`):**
- Primero Stripe, porque es la pasarela con la que se lanza (`docs/payments.md`). PayPal y Airwallex incrustados quedan para una fase posterior; Pin y eWAY ya son incrustados.
- Las cuentas existentes siguen con la página alojada hasta que se cambie su ajuste; las cuentas nuevas creadas en el asistente nacen con el pago dentro de la web. Un interruptor por cuenta, sin tocar las demás.
- El pago de prueba desde el panel no crea clientes ni reservas propios: el asistente explica cómo hacerlo por el flujo normal y se marca solo al llegar el evento firmado (ya existe `signed_event_received`).

| # | Tarea | PR | Riesgo | Depende de | Estado |
|---|---|---|---|---|---|
| 20.1 | Pago dentro de la web, parte común: acción `embedded` del intento, ruta que da al navegador lo que necesita, página `/pay/embedded/[ref]`, CSP propia de esa ruta, vuelta del pago y modo incrustado del simulador. | | Arquitectura | | Pendiente |
| 20.2 | Panel: "Can customers pay?" en Today y en la lista de salida a la venta, páginas de pasarelas en lenguaje llano, y asistente de conexión con la prueba de cobro explicada. | | Alto | | Pendiente |
| 20.3 | Stripe dentro de la web: Checkout incrustado, interruptor por cuenta y CSP de Stripe en la ruta de pago. | | Alto | 20.1 | Pendiente |
| 20.4 | Fallos y vueltas: script bloqueado o sin JavaScript, recarga, dos pestañas, intento caducado, enlaces de pago y saldo de la zona de cliente por la misma página, accesibilidad y e2e. | | Alto | 20.3 | Pendiente |
| 20.close | Cierre de fase 20 y documentos de cierre. | | Bajo | todas | Pendiente |

**Modelo:** riesgo bajo y medio, Sonnet con esfuerzo medio; riesgo alto y arquitectura, Opus con esfuerzo alto, plan en `docs/plans/` revisado por un Opus independiente antes del código y revisor Opus antes de fusionar. Todas las tareas de la fase tocan pagos: ninguna se fusiona sin revisor.

**Fuera de la fase (no se abren sin que Oscar lo pida):** modo real y su aprobación (plan 4.1 §14); 13.1c, el registro automático del webhook (bloqueada: no hay API de alta documentada ni sandbox); PayPal incrustado (SDK de botones) y Airwallex incrustado; Apple Pay y Google Pay con dominio propio; guardar tarjetas para cobros futuros.

## Criterios de aceptación

### 20.1 Parte común del pago dentro de la web (arquitectura; Opus; plan revisado antes del código)
1. **Contrato.** `ProviderPayment.nextAction` admite `{ type: 'embedded', … }` además de `redirect`, y el cuerpo de respuesta de `POST /booking-requests/:ref/payments` lo devuelve con esquema estricto y sin ningún secreto del servidor (clave secreta, secreto de webhook). El plan decide qué se guarda y qué se pide al proveedor en cada lectura del secreto de cliente (con el argumento por escrito); en ningún caso va a registros, auditoría, libro de pagos ni eventos crudos.
2. **Lectura para el navegador.** La ruta que da al navegador lo necesario para montar el componente exige lo mismo que iniciar el pago (dueño de la reserva o referencia de un enlace de pago vigente), valida la referencia con patrón estricto, tiene límite de ritmo y `Cache-Control: no-store`, y para un intento terminado, caducado o ajeno responde sin dar ningún secreto (404 o estado).
3. **Página.** `/pay/embedded/[ref]` es dinámica (nonce), `noindex`, sin cookies ni scripts de terceros fuera de los orígenes de la pasarela de esa sesión; muestra el importe y los datos que da la API y nada que calcule el navegador.
4. **CSP.** `contentSecurityPolicy` gana una opción para esta ruta con los orígenes salidos de una constante compartida por adaptador (como `CARD_PAGE_FRAME_ORIGINS`). Pruebas: el resto de páginas conserva `frame-src 'none'`; las páginas de tarjeta y de eWAY no admiten estos orígenes ni al revés; en navegadores sin CSP3 el origen del script está listado.
5. **Capacidad.** `capabilities.embeddedCheckout` en el manifiesto, con prueba en los dos sentidos (declarada solo si el adaptador devuelve la acción `embedded`) y cláusula nueva de la batería de contrato por capacidad, no por adaptador. Los adaptadores que no la declaran conservan manifiesto, hash y pruebas.
6. **Simulador.** Un modo incrustado del simulador (solo development, test y ci) que se monta en la página y permite pagar, fallar, pedir un paso extra tipo 3-D Secure y caducar, para que la e2e recorra: reserva, método tarjeta, página incrustada, pago, vuelta y estado pagado.
7. **Vuelta.** El pago vuelve a la página de retorno con el estado que da la API, nunca el de la URL; un pago pendiente se ve como pendiente; el navegador nunca marca nada como pagado.
8. **El libro no cambia.** Prueba de que un pago por la ruta incrustada y el mismo por la redirección dejan los mismos asientos, reparto y recibo; sin migración salvo justificación revisada.
9. **Documentación.** Sección "Pago incrustado" en `docs/adding-a-payment-adapter.md`; `docs/done/20.1.md` dice cómo se comprobó cada criterio.

### 20.2 Panel: ¿pueden pagar los clientes? (alto; Opus; sin pagos nuevos)
1. **Una respuesta.** Un único lugar dice, con datos que la API ya conoce, por qué medios puede pagar hoy un cliente (tarjeta por qué cuenta y en qué modo; transferencia con los datos bancarios guardados; nada) y qué falta, con enlace a donde se arregla (cuenta sin evento firmado, método apagado en las reglas de enrutado, condiciones sin publicar, datos bancarios sin guardar).
2. **No promete de más.** Mientras toda cuenta de pasarela es de modo prueba, la línea lo dice con esas palabras y no dice "customers can pay by card" para producción; en `production` solo cuenta la transferencia. Prueba en tabla con entornos y estados de cuenta.
3. **Dónde sale.** En Today ("Needs you") cuando hay algo que arreglar, y como línea de la lista de salida a la venta; "Go live" sigue sin activar pagos y lo sigue diciendo, ahora con ese enlace. No cambia qué bloquea abrir un paquete.
4. **Lenguaje llano.** Las páginas de pasarelas (lista, cuenta, transferencia, reglas) y el asistente de conexión dejan de usar en el texto principal términos de desarrollador (webhook, idempotency, adapter key, endpoint); lo técnico queda plegado en "Technical details". Prueba de completitud con lista de palabras prohibidas en el texto principal. Se corrige "Copy it now and register it with the provider" también para la transferencia manual.
5. **Prueba de cobro explicada.** El asistente da los pasos de un pago de prueba por el flujo normal (qué reserva hacer y con qué tarjeta de prueba del proveedor) y el paso se marca solo al llegar el evento firmado; no automatiza pantallas del proveedor ni crea clientes o reservas.
6. **Un solo texto.** "Customers cannot book" (Today) y "Travellers can book it" (lista) salen de un único origen.
7. **Permisos y secretos.** Sin permisos nuevos; cada línea solo se ve con su permiso de lectura; ningún secreto en respuestas, registros ni auditoría; lecturas nuevas con `Cache-Control: no-store`; si añade peticiones, entran en `mutations.registry.ts`.
8. **Calidad.** Textos en `en-AU.admin.json`, WCAG 2.2 AA, e2e con el simulador (cuenta conectada, sin cuenta, y transferencia sin datos guardados).

### 20.3 Stripe dentro de la web (alto; Opus; depende de 20.1)
1. **Sesión incrustada.** Con el interruptor de la cuenta encendido, el adaptador crea Checkout Sessions incrustadas y devuelve la acción `embedded`; apagado, se comporta exactamente como hoy (mismas pruebas). El plan fija los parámetros con la documentación vigente de Stripe y los marca como **SIN VERIFICAR** hasta el sandbox.
2. **Interruptor por cuenta.** Apagado en las cuentas existentes y encendido en las que crea el asistente; cambiarlo exige el mismo permiso y paso reforzado que cambiar la cuenta; se audita; el plan dice dónde vive (ajuste existente o migración justificada).
3. **Estados.** La tabla de estados de sesión y de PaymentIntent no cambia: `open` es `requires_action`, `complete` según `payment_status`, la caducidad cancela; los webhooks, la conciliación, los reembolsos y las disputas no cambian. Pruebas contra el Stripe falso: pago, rechazo, 3-D Secure, método asíncrono, caducidad, sesión reutilizada y reintento con la misma clave.
4. **CSP de Stripe.** Los orígenes de Stripe en una constante compartida con la fuente (página oficial y fecha) en `docs/research/payment-providers.md`; solo en la ruta incrustada; pruebas negativas.
5. **Billeteras.** Sin Apple Pay ni Google Pay anunciados por la web hasta que el dominio esté verificado; el texto sale de los métodos que el manifiesto declara. La verificación del dominio queda en `docs/BLOCKED.md`.
6. **Estado.** El adaptador sigue `experimental`; las cláusulas incrustadas entran en `test:sandbox` sin saltarse ninguna (`check:no-skipped`); sin claves reales.

### 20.4 Fallos y vueltas (alto; Opus; depende de 20.3)
1. **Respaldo.** Si el script o el componente no cargan (bloqueo, red, CSP) en un tiempo fijo, la página lo dice y ofrece pagar en la página del proveedor o por transferencia, sin dos intentos vivos para una reserva (`payment_attempt_in_progress`). El plan decide si el respaldo reutiliza o cancela el intento y lo prueba.
2. **Sin JavaScript.** Con JavaScript apagado, el flujo de hoy sigue funcionando por la redirección.
3. **Recarga, dos pestañas e intentos caducados.** Recargar a mitad de pago, abrir la página en dos pestañas o volver a un intento caducado o ya pagado muestra el estado correcto y nunca abre un segundo cobro. Pruebas con el simulador.
4. **Una sola página.** Los enlaces de pago (`/pay/…`) y "pay your balance" de la zona de cliente usan la misma página incrustada y el mismo respaldo; el comportamiento del cobro es el de siempre.
5. **Accesibilidad.** WCAG 2.2 AA: el foco va al título al cargar, estado en región `aria-live`, `title` en cada iframe, teclado completo, 320 px, sin animación con `prefers-reduced-motion`.
6. **e2e.** Con el simulador incrustado: pago correcto, rechazo, paso extra, script bloqueado (`route.abort`), recarga a mitad, intento caducado y enlace de pago.
7. **Sin importes en el navegador.** Prueba que falla si el código de la página calcula o formatea un total que no venga de la API.

### 20.close
Cierre de fase según `docs/autonomous.md`: batería completa sobre `main`, repaso de cada criterio, tareas de corrección `20.fix-N` si no se cumple alguno, y actualización de `docs/STATE.md`, `docs/BLOCKED.md`, `docs/FINAL-REVIEW.md` y `docs/decisions.md`.

## Revisión de Oscar

1. **Claves de prueba de Stripe** (`STRIPE_SANDBOX_*`) y su `test:sandbox`: sin ellas el pago incrustado de Stripe solo se ha probado contra un Stripe falso. En staging se puede ver con esas claves; el simulador no corre en staging.
2. **Apple Pay y Google Pay:** verificar el dominio de la web en Stripe; hasta entonces no se anuncian.
3. **Confirmación escrita de Stripe** de que acepta un operador de viajes prepagados (ya en `docs/BLOCKED.md`).
4. **Modo real:** sigue sin existir; exige un adaptador `verified`, tu aprobación expresa y una tarea propia.
5. **Mirar a mano** la página incrustada con lector de pantalla y en móvil; solo hay pruebas automáticas.
