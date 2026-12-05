# fix-owner-step-up El owner no repite el código salvo en acciones críticas

- **Estado:** hecha con pendientes (revisor independiente sin lanzar: ver "Sin verificar")
- **PR:** #129
- **Modelo:** Opus
- **Revisor:** pendiente

## Qué se hizo

Un owner cuya sesión pasó un TOTP al entrar cumple el paso reforzado toda la sesión, salvo en permisos con `alwaysFreshStepUp: true`, que piden código de 5 minutos a todos. Regla en `stepUpSatisfiedBy` (`access.service.ts`), owner leído de los roles en cada petición; claves de API y no owners, igual que antes. `GET /auth/staff/session` añade `stepUpBySession` y `freshCodeRequired`; la auditoría marca `_context.stepUp: session_mfa`.

## Cómo se comprobó

- Críticos = `access.user.manage`, `access.role.manage`, `integrations.apiKey.manage`, `payments.providerAccount.manage`, `payments.providerAccount.manageCredentials`, `privacy.customer.erase` → `critical_permissions_are_exactly_the_declared_list` (`apps/api/test/platform/access.test.ts`). Los demás permisos con step-up no son críticos (lista en `docs/plans/fix-owner-step-up.md`).
- Casos 1–8 del encargo (owner/no owner, fresco/viejo, sin MFA, clave de API, rol quitado) → tablas en `apps/api/test/platform/step-up-policy.test.ts`; por HTTP en `access.test.ts` (manifiesto completo con no owner y con owner; recovery code; rol quitado a media sesión; vista de sesión).
- Web sin lógica propia (solo reacciona a `step_up_required`) → e2e `pricing-panel.spec.ts`: owner con MFA de hace 10 min publica sin aviso; el aviso sigue en `admin-gateway-wizard.spec.ts` (crítico).
- Auditoría `session_mfa` → `site-locales.test.ts`; con código reciente, sin marca → `access.test.ts`.
- Pruebas cambiadas solo porque cambió el requisito (owner con MFA vieja en acción no crítica ya no se rechaza): `access.test.ts` (manifiesto), `site-locales.test.ts`, `instant.test.ts`, `export-consent.test.ts`, `webhooks.test.ts`, e2e `locale-switch` y `supplier-payments`. Cada una comprueba ahora la regla de 5 min con un no owner o con una sesión sin TOTP.

## Sin verificar

El hilo no tenía herramienta para lanzar subagentes: ni revisión del plan ni verificador ni revisor independientes. Sin fusionar. En local fallan también en `main`: `catalogue/panel.test.ts` (2), `payments/ledger.test.ts` (2) y `ops/backup.test.ts` (sin superusuario); CI decide. e2e solo en CI.

## Decisiones tomadas sin Oscar

`integrations.apiKey.manage` y `payments.providerAccount.manage` críticos (conservador); `privacy.customer.export` no. Se deshace quitando `alwaysFreshStepUp` del manifiesto. Revocar las otras sesiones propias sigue pidiendo código reciente (no es un permiso).

## Para la revisión de Oscar

Decisión para el coordinador (docs/decisions.md): "2026-12-06 · Paso reforzado del owner: el TOTP de entrada vale toda la sesión salvo en permisos `alwaysFreshStepUp` (personal, roles, claves de API, cuentas y credenciales de pasarela, borrado de datos personales), que piden código de 5 minutos. No owners y claves de API, sin cambios." Redesplegar staging para notarlo.

## Bloqueado por algo externo

Nada

## Dependencias añadidas

Nada
