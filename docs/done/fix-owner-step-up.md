# fix-owner-step-up El owner no repite el código salvo en acciones críticas

- **Estado:** hecha con pendientes · **PR:** #129 · **Modelo:** Opus · **Revisor:** pendiente (sin herramienta de subagentes en el hilo)

## Qué se hizo

Un owner (según sus roles en cada petición) cuya sesión pasó un TOTP al entrar cumple el paso reforzado toda la sesión, salvo en permisos `alwaysFreshStepUp` (código de 5 min para todos). No owners y claves de API, sin cambios. `GET /auth/staff/session` añade `stepUpBySession` y `freshCodeRequired`; la auditoría marca `_context.stepUp: session_mfa`.

## Cómo se comprobó

- Críticos exactos (`access.user.manage`, `access.role.manage`, `integrations.apiKey.manage`, `payments.providerAccount.manage`, `payments.providerAccount.manageCredentials`, `privacy.customer.erase`) → `critical_permissions_are_exactly_the_declared_list` en `apps/api/test/platform/access.test.ts`; el resto de step-up, en `docs/plans/fix-owner-step-up.md`.
- Casos 1–8 del encargo → tablas en `apps/api/test/platform/step-up-policy.test.ts`; por HTTP en `access.test.ts` (barrido del manifiesto con no owner y con owner, código de recuperación, rol quitado a media sesión, vista de sesión).
- Web: solo reacciona a `step_up_required` → e2e `pricing-panel.spec.ts` (owner con MFA de hace 10 min publica sin aviso); el aviso sigue en `admin-gateway-wizard.spec.ts` (crítico).
- Auditoría → `site-locales.test.ts` (`session_mfa`) y `access.test.ts` (código reciente, sin marca).
- Cambiadas solo porque cambió el requisito (owner con MFA vieja en acción no crítica ya pasa; la regla de 5 min se prueba ahora con no owner o sesión sin TOTP): `access.test.ts`, `site-locales.test.ts`, `instant.test.ts`, `export-consent.test.ts`, `webhooks.test.ts`, e2e `locale-switch` y `supplier-payments`.

## Sin verificar

Sin revisión independiente del plan, verificador ni revisor: el hilo no podía lanzar subagentes. No se fusiona. En local fallan igual en `main`: `catalogue/panel` (2), `payments/ledger` (2), `ops/backup` (sin superusuario). e2e solo en CI.

## Decisiones tomadas sin Oscar

`integrations.apiKey.manage` y `payments.providerAccount.manage` críticos; `privacy.customer.export` no. Se deshace con `alwaysFreshStepUp` en el manifiesto. Revocar las otras sesiones propias sigue con código reciente.

## Para la revisión de Oscar

Decisión para el coordinador: "2026-12-06 · Paso reforzado del owner: el TOTP de entrada vale toda la sesión salvo en permisos `alwaysFreshStepUp` (personal, roles, claves de API, cuentas y credenciales de pasarela, borrado de datos personales). No owners y claves de API, sin cambios." Redesplegar staging.

## Bloqueado por algo externo

Nada · **Dependencias añadidas:** Nada
