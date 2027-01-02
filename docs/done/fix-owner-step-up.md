# fix-owner-step-up El owner no repite el código salvo en acciones críticas

- **Estado:** hecha con pendientes · **PR:** #129 · **Modelo:** Opus · **Revisor:** ronda 1, "no aprobar"; ronda 2, aprobar (`docs/reviews/fix-owner-step-up.md`, 23.5)

## Qué se hizo

Un owner (según sus roles en cada petición) cuya sesión pasó un TOTP al entrar cumple el paso reforzado toda la sesión, salvo en permisos `alwaysFreshStepUp` (código de 5 min para todos). No owners y claves de API, sin cambios. `GET /auth/staff/session` añade `stepUpBySession` y `freshCodeRequired`; la auditoría marca `_context.stepUp: session_mfa`.

## Cómo se comprobó

- Críticos exactos (`access.user.manage`, `access.role.manage`, `integrations.apiKey.manage`, `payments.method.manage`, `payments.providerAccount.manage`, `payments.providerAccount.manageCredentials`, `payments.refund.confirmManual`, `privacy.customer.erase`) → `critical_permissions_are_exactly_the_declared_list` en `apps/api/test/platform/access.test.ts`; el resto de step-up, en `docs/plans/fix-owner-step-up.md`.
- Casos 1–8 del encargo → tablas en `apps/api/test/platform/step-up-policy.test.ts`; por HTTP en `access.test.ts` (barrido del manifiesto con no owner y con owner, código de recuperación, rol quitado a media sesión, vista de sesión).
- Web: solo reacciona a `step_up_required` → e2e `pricing-panel.spec.ts` (owner con MFA de hace 10 min publica sin aviso); el aviso sigue en `admin-gateway-wizard.spec.ts` (crítico).
- Auditoría → `site-locales.test.ts` (`session_mfa`) y `access.test.ts` (código reciente, sin marca).
- Cambiadas solo porque cambió el requisito (owner con MFA vieja en acción no crítica ya pasa; la regla de 5 min se prueba ahora con no owner o sesión sin TOTP): `access.test.ts`, `site-locales.test.ts`, `instant.test.ts`, `export-consent.test.ts`, `webhooks.test.ts`, e2e `locale-switch` y `supplier-payments`.

## Ronda de revisión 1 ("no aprobar": tres hallazgos)

1. **Sesión que entró con código de recuperación ganaba la exención tras un step-up.** Columna `sessions.signInTotpAt` (migración `0048_session_sign_in_totp`, con CHECK solo personal y trigger que impide cambiarla); la pone solo el segundo factor de entrada con TOTP; `stepUpSatisfiedBy` y `stepUpView` se basan en ella; sesiones anteriores, nula (sin exención). Comprobado: `access.test.ts` → "the owner exemption rests on how the session signed in" (entrada real con código de recuperación + step-up TOTP + 6 min → `step_up_required`), "signInTotpAt cannot be changed" (trigger), "a session from before signInTotpAt existed"; tablas nuevas en `step-up-policy.test.ts`. La prueba que afirmaba lo contrario se sustituyó; `instant.test.ts` y `export-consent.test.ts` simulaban la entrada con recuperación anulando `mfaVerifiedAt` y ahora entran de verdad con código de recuperación (`signInStaffWithRecoveryCode`).
2. **Marca de auditoría en comprobaciones dentro de servicios.** `AccessService.authorise(db, auth, key, actor)` devuelve el actor con `stepUp: session_mfa`; lo usan `flags-admin` (ajuste financiero), `custom-fields` (publicar) y `automations/rules` (activar y permisos de las acciones). `assertPermission` rechaza un permiso con step-up (`step_up_check_needs_actor`), así ningún servicio puede olvidar la marca; el guard usa `checkPermission` también con claves de API. Comprobado: `access.test.ts` → "a financial setting changed on the strength of the sign-in check is audited with _context.stepUp: session_mfa; with a fresh code, unmarked"; `step-up-policy.test.ts` → `authorise`. `docs/deploy/guide.md` describe el comportamiento exacto.
3. **Adónde va el dinero, crítico.** `payments.method.manage` y `payments.refund.confirmManual` con `alwaysFreshStepUp`; `platform.setting.manageFinancial` sigue no crítico pero auditado (punto 2). Comprobado: lista exacta en `access.test.ts` y barrido de rutas del manifiesto con owner.

Pruebas locales: lint, typecheck, `test/platform`, `test/conventions`, automatizaciones, privacidad, contenido, informes, plantillas y pagos manuales/instantáneos: 1579 pasan; fallan 13 de `custom-fields-api` (CSV), igual en la rama sin estos cambios. e2e locales (Chrome): `pricing-panel`, `supplier-payments`, `admin-gateway-wizard`, `locale-switch`, `admin-integrations`, `automations`: 7 pasan.

## Sin verificar

Verificador y revisor de la ronda 2: los lanza el coordinador. No se fusiona desde el hilo. En local fallan igual en `main`: `catalogue/panel` (2), `payments/ledger` (2), `ops/backup` (sin superusuario). e2e solo en CI.

## Decisiones tomadas sin Oscar

`integrations.apiKey.manage` y `payments.providerAccount.manage` críticos; `privacy.customer.export` no. Se deshace con `alwaysFreshStepUp` en el manifiesto. Revocar las otras sesiones propias sigue con código reciente.

## Para la revisión de Oscar

Decisión para el coordinador: "2026-12-06 · Paso reforzado del owner: si la sesión entró con TOTP, ese código vale toda la sesión salvo en permisos `alwaysFreshStepUp` (personal, roles, claves de API, cuentas y credenciales de pasarela, datos de cobro de transferencia y PayID, destino de reembolsos manuales, borrado de datos personales). Una sesión que entró con código de recuperación, o abierta antes del cambio, no tiene la exención. Toda acción autorizada así queda auditada con `_context.stepUp: session_mfa`. No owners y claves de API, sin cambios." Redesplegar staging (migración 0048; los owners deben volver a entrar para tener la exención).

## Bloqueado por algo externo

Nada · **Dependencias añadidas:** Nada
