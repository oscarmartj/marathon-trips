# fix-owner-step-up: el owner no repite el código salvo en acciones críticas

Riesgo alto (autenticación y permisos). Decisión de Oscar del 2026-12-06: el código del autenticador a cada acción hace el panel inutilizable.

## Regla nueva

Para un permiso con `requiresStepUp: true`, `AccessService.assertPermission` acepta la petición si:

1. hubo un TOTP en esta sesión hace 5 minutos o menos (`STEP_UP_WINDOW_MS`, igual que hoy): **código reciente** (`fresh_code`); o
2. la petición es de **sesión** (no clave de API), `session.signInTotpAt` no es nulo (la sesión **entró** con un TOTP real; el inicio con código de recuperación y las sesiones anteriores a la migración 0048 lo dejan nulo; ver la ronda de revisión 1), el usuario es **owner según sus roles actuales**, leídos en esta misma petición, y el permiso **no** es crítico: **MFA de la sesión** (`session_mfa`).

En cualquier otro caso, `403 step_up_required` como hoy. Las claves de API siguen sin poder usar ningún permiso con step-up (la comprobación existente va antes y no cambia). La duración de las sesiones del personal (12 h absolutas, 2 h de inactividad) no cambia.

## Permisos críticos (siempre código reciente, también para el owner)

Propiedad declarada en la definición del permiso: `alwaysFreshStepUp: true`. El registro rechaza al arrancar un permiso con `alwaysFreshStepUp` sin `requiresStepUp` (no tendría sentido y escondería un error).

Todos los permisos con `requiresStepUp: true` (inventario hecho con el registro, no con grep; la lista de críticos es la de la tabla, con las filas añadidas en la ronda de revisión 1, y la prueba `critical_permissions_are_exactly_the_declared_list` la fija):

| Categoría de Oscar | Clave | Crítica |
|---|---|---|
| Personal y roles | `access.user.manage`, `access.role.manage` | sí |
| Personal y roles (credencial que actúa con permisos de un miembro del personal) | `integrations.apiKey.manage` | sí (decisión conservadora, ver abajo) |
| Credenciales de pasarela y modo real | `payments.providerAccount.manageCredentials` | sí |
| Adónde va el dinero (datos de cobro de transferencia y PayID; destino de un reembolso manual; añadidos en la ronda de revisión 1) | `payments.method.manage`, `payments.refund.confirmManual` | sí |
| Credenciales de pasarela y modo real (activar, pausar o retirar una cuenta de pasarela; hoy no hay ruta a modo real, y cuando exista pasará por aquí o por un permiso nuevo que también se marque) | `payments.providerAccount.manage` | sí |
| Borrado de datos personales | `privacy.customer.erase` | sí |
| Resto | `platform.setting.manageFinancial`, `integrations.webhook.manage`, `common.customField.publish`, `content.locale.manage`, `exports.*.generate`, `suppliers.*` (registrar y anular pagos), `payments.routingRule.manage`, `payments.payment.confirmTransfer`, `payments.payment.void`, `payments.refund.request`, `payments.dispute.evidence`, `payments.reconciliation.run`, `payments.export.accountant`, `bookings.booking.confirm/amend/cancel`, `privacy.customer.export`, `catalogue.claim.manage`, `catalogue.package.setInstantBooking`, `pricing.*` (publicar, reglas, códigos, políticas), `automations.rule.enable` | no |

## Diseño

- `permissions.ts`: campo `alwaysFreshStepUp?: boolean` en `PermissionDef`, normalizado a `false` en el registro, con la validación de arriba.
- `access.service.ts`: función pura exportada `stepUpSatisfiedBy(def, auth, isOwner, now): 'not_required' | 'fresh_code' | 'session_mfa' | null`. `assertPermission` la usa con `eff.isOwner` (de `effectiveFor`, que ya consulta los roles en cada petición y da `isOwner: false` a una clave de API) y devuelve también cómo se cumplió. Si el owner pierde el rol, la siguiente petición ya no es owner: sin exención.
- Auditoría: `AccessGuard` guarda en `req.stepUp` cómo se cumplió el step-up de la ruta; `actorOf(req)` pasa `AuditActor.stepUp` solo cuando es `session_mfa`, y `AuditService.record` lo añade a `changes._context.stepUp`. Sin la marca, una acción con step-up se confirmó con código reciente, como antes (así las entradas de auditoría de siempre no cambian; anotar también `fresh_code` cambiaba todas las entradas de acciones con step-up). Las comprobaciones secundarias desde servicios (M12) **sí** se marcan: `AccessService.authorise(db, auth, key, actor)` devuelve el actor con `stepUp: session_mfa` (usado en ajustes financieros, publicar campos personalizados y automatizaciones) y `assertPermission` rechaza un permiso con step-up (`step_up_check_needs_actor`), para que ningún servicio olvide la marca (ronda de revisión 1, punto 2). Una migración nueva, `0048_session_sign_in_totp`, sobre `sessions` (ver abajo); ninguna sobre `permissions`.
- `GET /auth/staff/session`: `stepUpValidUntil` sigue siendo el fin de la ventana de código reciente (sin cambio de significado). Campos nuevos: `stepUpBySession` (true si owner con MFA en la sesión) y `freshCodeRequired` (lista de permisos que el usuario tiene y que ahora mismo pedirían código: todos los de step-up si no hay exención, solo los críticos si la hay; vacía dentro de la ventana). El panel no decide nada con ello hoy (ver web), pero la API es la fuente.
- Web: `useStepUp` ya es reactivo: solo pide código cuando la API contesta `step_up_required`. No hay comprobación previa en el cliente (`stepUpValidUntil` solo aparece en el tipo de `server-session.ts`). Se actualiza el tipo `StaffSession` y se añade una aserción e2e: el owner con la MFA envejecida publica una versión de precios sin ver el aviso.
- Revocar las otras sesiones propias (`session-list.service.ts`) no es un permiso: sigue pidiendo código reciente. Fuera de alcance, igual que el step-up de clientes.

## Pruebas (primero las de fallo)

Unitarias, tabla en `apps/api/test/platform/step-up-policy.test.ts` sobre `stepUpSatisfiedBy` y sobre `assertPermission` con un `effective` simulado:

- owner + no crítico + MFA vieja → permitido (`session_mfa`)
- owner + crítico + MFA vieja → `step_up_required`
- owner + crítico + MFA reciente → permitido (`fresh_code`)
- no owner + step-up + MFA vieja → `step_up_required`
- no owner + MFA reciente → permitido
- owner cuya sesión no entró con TOTP (`signInTotpAt` nulo: código de recuperación o sesión anterior a la migración) → `step_up_required`, también tras un step-up con TOTP
- clave de API → `api_key_cannot_use_step_up_permission` como hoy
- owner al que se quita el rol (segunda llamada con roles actuales sin owner) → `step_up_required`
- MFA en el futuro (reloj): se mantiene la comparación de antes, así que cuenta como código reciente (`fresh_code`, sin marca de auditoría) y nunca como `session_mfa`; la tabla lo fija (followups).
- registro: `alwaysFreshStepUp` sin `requiresStepUp` → error; la lista de críticos es exactamente la de la tabla.

Base de datos: una prueba HTTP: owner con MFA vieja publica una regla (200, auditoría con `stepUp: session_mfa`) y no puede crear personal (`step_up_required`); quitarle el rol owner y darle un rol con el permiso → `step_up_required`. Las pruebas existentes que usan un owner "stale" en una acción no crítica se ajustan solo porque cambió el requisito (usar un no owner o una acción crítica), y se listan en el done.

## Lo que no se hace

No se cambia la duración de las sesiones, ni el step-up de clientes, ni la revocación de sesiones propias, ni la tabla `permissions`. La única migración es la 0048 (`sessions.signInTotpAt`, de la ronda de revisión 1). No se añaden dependencias.

## Supuestos (en vez de preguntar a Oscar)

- `integrations.apiKey.manage` y `payments.providerAccount.manage` cuentan como críticos (conservador; se deshace quitando un `alwaysFreshStepUp`). `payments.method.manage` y `payments.refund.confirmManual` también, desde la ronda de revisión 1. `payments.routingRule.manage` no (ver `docs/done/fix-owner-step-up-followups.md`).
- `privacy.customer.export` no es borrado: no crítico (lo marca Oscar si quiere).

## Ronda de revisión 1 (revisor: "no aprobar")

1. La exención depende de cómo **entró** la sesión, no de su último TOTP (que el step-up también mueve). Columna nueva `sessions.signInTotpAt` (migración 0048): la pone solo la verificación del segundo factor al entrar con TOTP; un trigger impide cambiarla después; CHECK solo personal. Sesiones anteriores: nula, sin exención (conservador). `stepUpSatisfiedBy` usa `mfaVerifiedAt` para el código reciente y `signInTotpAt` para `session_mfa`.
2. Marca de auditoría también en las comprobaciones dentro de servicios: `AccessService.authorise(db, auth, key, actor)` devuelve el actor con `stepUp: session_mfa` cuando corresponde; `assertPermission` rechaza (error de programación) un permiso con step-up, así ningún servicio puede olvidar la marca. Usado en ajustes financieros, publicar campos personalizados y automatizaciones.
3. Críticos también `payments.method.manage` y `payments.refund.confirmManual` (adónde va el dinero). `platform.setting.manageFinancial` sigue sin ser crítico, pero auditado (punto 2).
