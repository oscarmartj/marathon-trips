# Fase 13: asistente para conectar pasarelas de pago

**Objetivo:** encargo de Oscar (2026-12-04): un recorrido guiado en el panel para conectar cada pasarela (Stripe, PayPal, Pin, eWAY, Airwallex, Stripe pago aplazado y transferencia/PayID) sin buscar en la web de cada proveedor, con la vista puesta en cobrar dinero real algún día. Plan: `docs/plans/13.1-gateway-connect-wizard.md` (revisado por un Opus independiente: "aprobar con cambios", aplicados).

**Reglas de la fase:** sin dinero real, sin cuentas externas, sin claves reales y sin automatizar altas, condiciones, KYC ni ninguna pantalla de consentimiento: el asistente solo enlaza o describe. `CHECK (mode = 'test')` sigue; un adaptador que no es `verified` no pasa a real y el asistente no añade ningún camino que lo rodee. Ninguna tarea de la fase quita el CHECK: eso es la tarea futura de modo real (plan 4.1 §14), con aprobación expresa de Oscar. Sin permisos nuevos, sin dependencias nuevas.

**Referencia:** `docs/done/4.1.md`, `4.2.md`, `9.1.md`, `9.2.md`, `9.3.md`, `docs/plans/4.1-provider-accounts-panel.md`, `docs/adding-a-payment-adapter.md`, `docs/research/payment-providers.md`, `docs/decisions.md` (2026-11-26, 2026-11-29), `docs/BLOCKED.md`.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 13.1a | API del asistente: guía por pasarela con datos, recorrido por cuenta, métodos, aviso de clave real y auditoría de rechazos. | #117 | Alto | En curso |
| 13.1b | Web del asistente: páginas `/admin/gateways/connect…`, textos en `en-AU.admin.json`, accesibilidad y e2e. | #118 | Alto | Hecha (PR #118) |
| 13.1c | Registro automático del endpoint de webhook donde la API del proveedor lo permita. **Bloqueada:** el repo no documenta ninguna API de alta de endpoint. | | Alto | Bloqueada |

**Modelo:** las tres son de riesgo alto (pagos, credenciales, permisos): Opus con esfuerzo alto, plan revisado por un Opus independiente y revisor Opus antes de fusionar. 13.1c necesita **su propio plan revisado** antes de cualquier código.

## Criterios de aceptación

- **13.1a (riesgo alto; Opus; sin migración).**
  1. **Guías.** `packages/shared/src/payments/gateway-setup-guides.ts` tiene una guía por cada adaptador registrado (y ninguna de `planned`), solo datos y sin textos: pasos en el proveedor, enlaces, qué copiar, notas, webhook (eventos), permisos de clave documentados, métodos y variables de `test:sandbox`. Prueba de cobertura.
  2. **Enlaces.** Cada URL es `https` y aparece literalmente en `docs/research/payment-providers.md` o `docs/adding-a-payment-adapter.md`; donde no hay URL documentada, el paso lleva la nota `link_not_yet_documented` y ningún enlace (prueba: nunca las dos cosas en un paso).
  3. **Notas con fuente.** Cada código de nota (viajes, sole trader, hechos sin verificar, métodos…) cita un archivo del repo y un fragmento literal que está en él (prueba).
  4. **Eventos.** Las guías de `stripe` y `stripe_bnpl` piden todos los eventos que lee el adaptador, **disputas incluidas** (`charge.dispute.*`), y nada más; la de `paypal`, los de la prueba de conexión más reversiones y disputas; la de `airwallex` pide además todos los de disputa, contracargo y reversión (nota con fuente). Constantes exportadas, sin cambio de comportamiento.
  5. **Métodos.** `methods` sale solo de lo que el repo declara: Stripe `card`, `apple_pay`, `google_pay` (ofrecidos por la tarjeta de Checkout) sin paso de dominio de Apple Pay; Link `not_offered` (necesita una tarea de código); Pin y eWAY sin Apple ni Google Pay (`not_available`); `stripe_bnpl` con `afterpay_clearpay`, `klarna`, `zip` y los límites de `BNPL_METHODS` marcados sin verificar, segunda cuenta de Stripe, confirmación escrita y prohibición de "Pre-orders" de Afterpay. Por cuenta: declarado, regla de enrutado (`enabled`/`disabled`/`none`), interruptor manual y `enabledAtProvider: 'unknown'`. Prueba en tabla `method_status_table`.
  6. **Lecturas.** `GET /admin/payments/setup-guides` y `GET /admin/payments/provider-accounts/:id/setup`, con `payments.providerAccount.read`, `Cache-Control: no-store`, solo GET, sin ningún secreto en respuesta, registro ni auditoría (captura de stdout/stderr).
  7. **Recorrido.** Pasos `credentials_saved`, `connection_tested`, `signed_event_received`, `active_test_mode`, `sandbox_evidence`, `adapter_verified`, `live_eligible`, `live`, derivados sin estado propio; cada código de prueba de conexión tiene su estado (tabla).
  8. **Evento firmado.** Por tipo de evento de la guía, visto o no desde `credentialsChangedAt`; `done` con al menos uno y sin `bad_signature` posterior. Pruebas: tipos vistos, cambio solo de clave vuelve a `waiting`, reintento con el secreto anterior bloquea hasta un evento nuevo, una entrega rechazada nunca cuenta.
  9. **Real nunca.** `live_eligible` y `live` siempre `blocked` en esta fase, con motivos cerrados (`live_mode_not_built`, `environment_not_production`, `adapter_not_verified`, `adapter_test_only`, `adapter_cannot_be_verified`, `gateway_identity_not_bound`, `provider_approval_not_recorded`), también con un adaptador falso `verified` en producción. Ninguna ruta nueva acepta ni cambia `mode`.
  10. **Clave real.** Un valor rechazado que empieza por un prefijo de clave real tomado de los `samples.rejected` de su campo añade `liveLooking: [campo]` al 422, nunca el valor; nunca para el secreto del webhook; no se guarda nada.
  11. **Auditoría de rechazos.** `payments.providerAccount.credentialsRefused` para cambios de credenciales y de secreto del webhook rechazados (forma o prueba fallida), con código y sin valores; el rechazo del alta lleva `liveLooking`.
  12. **Fallos y concurrencia.** Claves erróneas y errores del proveedor (401, 500, tiempo agotado) no cambian nada; dos cambios con la misma `version`: uno gana, el otro 409.
  13. **Documentación.** Sección "Asistente" en `docs/adding-a-payment-adapter.md`; `docs/done/13.1a.md` dice cómo se comprobó cada criterio.
- **13.1b (riesgo alto; Opus; depende de 13.1a).**
  1. Páginas `/admin/gateways/connect` y `/admin/gateways/connect/[adapterKey]` que usan solo las rutas de 4.1 y de 13.1a.
  2. Textos en `en-AU.admin.json` para cada paso y cada nota de las guías (prueba de completitud), sin cadenas fijas ni afirmaciones de aprobación de un proveedor.
  3. Credenciales en campos `password` sin autocompletar, nunca prellenados ni guardados en URL o almacenamiento del navegador (prueba).
  4. La URL del webhook se muestra una sola vez; perderla lleva a regenerarla con segundo factor.
  5. "Why this account can't take real payments yet" muestra los motivos de 13.1a y la lista de variables de `test:sandbox`; en producción explica que no se crean cuentas hasta el modo real.
  6. WCAG 2.2 AA (lista ordenada con `aria-current`, foco, regiones de estado, enlaces externos marcados, teclado).
  7. e2e `admin-gateway-wizard.spec.ts` con el simulador (alta, URL una vez, prueba, evento firmado, activar, motivos de "no real").
- **13.1c (bloqueada; dirección, no tarea lista).**
  1. No empieza sin una API de alta de endpoint documentada en el repo y probada en un sandbox real, y sin **su propio plan revisado**.
  2. Solo cuentas de modo prueba; rechazado en producción; sin pedir claves con más alcance que las de hoy.
  3. El secreto se captura en el servidor, cifrado, y nunca vuelve al cliente ni a registros.
  4. Idempotente (`version` y clave del proveedor); un fallo no cambia nada y la URL anterior sigue valiendo; un endpoint huérfano abre una tarea.

## Revisión de Oscar

1. **Cuentas y condiciones en cada proveedor:** las abres tú; el asistente solo enlaza.
2. **Aprobación escrita** de cada proveedor para viajes prepagados de un sole trader con ABN; la constancia en el panel se hará en la tarea de modo real.
3. **Sandbox y `test:sandbox`:** conectar un sandbox en el panel de `staging` sirve para ensayar, pero no produce la evidencia de `verified`.
4. **Servidor:** los webhooks necesitan un `API_BASE_URL` público por HTTPS; `docs/deploy` no describe `staging`.
