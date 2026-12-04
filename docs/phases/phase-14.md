# Fase 14: puesta en marcha de Oscar

**Objetivo:** encargo de Oscar (2026-12-05): poder ejecutar todo el sistema él mismo en un entorno web, con un solo comando y una guía corta, y ensayar las pasarelas con claves de sandbox sin tocar producción. Esta fase solo prepara archivos del repositorio y pruebas: **Oscar** compra el servidor, el dominio y ejecuta el script.

**Reglas de la fase:** no se despliega nada, no se crean cuentas, no se usan claves reales y no se activa el modo real de ninguna pasarela. Sin dinero real. Sin migración y sin dependencias nuevas. No se debilita `scripts/check-deploy-config.mjs`: el puerto 4000 sigue sin publicarse y se mantienen `TRUST_PROXY` y `WEB_TRUSTED_PROXY_HOPS`.

**Referencia:** `docs/deploy/guide.md`, `docs/done/13.1a.md`, `docs/done/13.1b.md`, `docs/plans/13.1-gateway-connect-wizard.md`, `docs/plans/14.1-deploy-bootstrap.md`, `docs/BLOCKED.md`.

| # | Tarea | PR | Riesgo | Estado |
|---|---|---|---|---|
| 14.1 | Arranque de despliegue para Oscar: perfil `staging`, script `scripts/deploy/bootstrap.sh`, pruebas y guía. | | Medio | En curso |
| 14.2 | Alta de carreras más rápida en el panel: país, ciudad y zona horaria enlazados, y fecha exacta que crea la primera edición. | | Medio | En curso |

**Modelo:** 14.1 es de riesgo medio: Sonnet con esfuerzo medio, plan en `docs/plans/14.1-deploy-bootstrap.md`, verificador antes de fusionar (sin revisor: no toca pagos, precios ni permisos de la API).

## Criterios de aceptación

- **14.1 (riesgo medio; Sonnet; sin migración ni dependencias).**
  1. **Perfil `staging`.** `deploy/docker-compose.staging.yml` (se aplica sobre `docker-compose.prod.yml`) fija `APP_ENV: staging`, `MAIL_MODE: catch`, `COOKIE_SECURE` y las claves obligatorias heredadas, sin modo real, y `deploy/staging.env.example` lo acompaña. El plan documenta qué cambia `APP_ENV` en la API (correo, cookies, claves, pagos, webhooks, seed, monitor). Prueba: `scripts/check-deploy-config.test.mjs`.
  2. **Sin debilitar la configuración de producción.** `check-deploy-config` sigue exigiendo puerto 4000 sin publicar, `TRUST_PROXY` y `WEB_TRUSTED_PROXY_HOPS` en producción y ahora comprueba también `staging`: `APP_ENV` exactamente `staging`, correo en `catch`, cookies seguras, nada publicado salvo Caddy y ninguna ruta a la API salvo `/api/payments/webhooks/*`. Pruebas con una variante rota por regla.
  3. **Webhooks alcanzables.** En `staging`, `API_BASE_URL` de la API es `https://<SITE_ADDRESS>/api` y `Caddyfile.staging` envía a la API solo `/api/payments/webhooks/*` (sin el prefijo `/api`). El plan explica por qué el proxy `/api` de la web no sirve (no reenvía las cabeceras de firma). Prueba: `check-deploy-config.test.mjs`.
  4. **Script de arranque.** `scripts/deploy/bootstrap.sh --domain <host> --env staging|production`: comprueba Docker y el plugin compose; crea `deploy/<env>.env` solo si falta (modo 600, secretos con `openssl rand -base64 32`, `APP_ENCRYPTION_KEY` exactamente 32 bytes en base64); no escribe ni muestra ningún secreto en pantalla; nunca sobrescribe un archivo existente; fija `SITE_ADDRESS` y `WEB_ORIGIN` con `https://`; levanta la base, crea los roles, construye, arranca y espera a que todo esté sano; imprime los pasos siguientes (primer owner, URL, copia de `APP_ENCRYPTION_KEY` fuera del servidor). Es repetible.
  5. **Rechazos.** Se niega con `localhost`, una IP, `http://`, un puerto o una ruta; con `--env production` sin `--i-understand-production`; con un archivo `.env` existente de otro dominio, con un secreto vacío o con una clave de cifrado que no sea de 32 bytes. `--dry-run` imprime los pasos sin ejecutar `docker` ni escribir archivos.
  6. **Pruebas.** `scripts/deploy/bootstrap.test.mjs` (parte de `pnpm lint`) con un `docker` falso: modo seco, rechazos, archivo existente intacto, longitudes de claves, ningún secreto en la salida ni en la línea de órdenes de `docker`, fallos (sin Docker, pila que no llega a sana).
  7. **Guía.** `docs/deploy/guide.md` empieza con "Arranque rápido" (qué comprar, DNS, clonar, script, primer owner, qué comprobar), tiene una sección "Entorno de pruebas (staging)" y la lista de lo que solo puede hacer Oscar; se mantienen las secciones y hechos anteriores, y sigue diciendo que nadie la ha ejecutado todavía. Documenta el nombre de prueba `<ip-con-guiones>.sslip.io` solo para ensayos.
  8. **Constancia.** `docs/done/14.1.md` dice cómo se comprobó cada criterio; `docs/autonomous.md` tiene la fila 14.1 y `scripts/check-dependency-table.mjs` pasa.
- **14.2 (riesgo medio; Sonnet; depende de 14.1; sin migración ni dependencias).** Plan: `docs/plans/14.2-race-form-geo-date.md`.
  1. **País.** El formulario de nueva carrera elige el país en una lista por nombre en inglés (`Intl.DisplayNames`) y guarda el código ISO. Datos en `packages/shared/src/geo`, cargados solo en ese formulario (importación diferida).
  2. **Zona horaria enlazada.** Solo se ofrecen las zonas IANA del país elegido; con una sola zona se preselecciona. Cambiar el país borra la ciudad y nunca deja una pareja incoherente. Los datos salen de `zone.tab` con `scripts/generate-geo-zones.mjs`, sin dependencia.
  3. **Ciudad.** Sugerencias de ciudades conocidas del país con texto libre permitido; elegir una ciudad sugerida fija su zona.
  4. **Validación en la API.** `timeZone` debe ser una zona IANA válida y del `countryCode`, con los códigos `country_code_unknown`, `time_zone_unknown` y `time_zone_country_mismatch` (422); minúsculas y vacío dan `validation_failed`. En la edición solo se comprueba una pareja que cambia. La importación CSV informa de la fila.
  5. **Fecha exacta.** "Race date" (opcional en borrador), "End date" y "Date confirmed" crean la primera edición en la misma transacción que la carrera (año de la fecha, fin igual al inicio por defecto, `provisional` salvo confirmada, estado `draft`) y rellenan el mes habitual. Fechas de calendario sin desplazamiento de zona (31 dic y 1 ene, zonas lejos de UTC).
  6. **Publicar.** Una carrera solo se publica con una edición con fecha de inicio (`race_needs_date`, 409); un borrador no la necesita.
  7. **Accesibilidad y copia.** Controles nativos con etiqueta, pista enlazada, teclado y foco visibles; todo el texto por `en-AU.admin.json`.
  8. **Pruebas.** Datos (códigos, zonas por `Intl`, cada zona en un país), API en tablas con caminos de fallo, componentes web y e2e (Australia, Brisbane, fecha). `docs/done/14.2.md` lo documenta y `scripts/check-dependency-table.mjs` pasa.

## Revisión de Oscar

1. **Ejecutar el script de verdad** en un servidor tuyo (el repositorio no lo ha podido probar contra Docker, Caddy ni Let's Encrypt reales).
2. **Comprobar el webhook de staging** con un sandbox real (el primero que conectes): que el evento firmado llega a la API a través de `Caddyfile.staging`.
3. **Producción:** el acceso de las pasarelas a la API (webhooks) no existe todavía en `Caddyfile`; es una decisión para la tarea del modo real.
