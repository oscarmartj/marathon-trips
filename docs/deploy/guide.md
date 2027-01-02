# Guía de despliegue: un servidor en Sídney con Docker Compose

Para Oscar. Sigue la combinación B de `docs/research/hosting.md` (recomendada en la tarea 0.7): un servidor Linux en AWS Lightsail, región Sídney, con Docker Compose y Caddy. **Esta guía no despliega nada; nadie la ha ejecutado todavía.** Precios y límites: ver la investigación (Lightsail 2 GB, US$12/mes, precio de lista de 2026-11-11, sin convertir a AUD). Alternativa sin servidor propio: combinación A de la investigación; esta guía no la cubre.

Archivos: `deploy/docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/production.env.example`, `deploy/db-init-prod.sql`, el perfil de pruebas (`deploy/docker-compose.staging.yml`, `deploy/Caddyfile.staging`, `deploy/staging.env.example`), `scripts/deploy/bootstrap.sh`, `scripts/backup/` (copias y restauración, tarea 8.6). `pnpm lint` ejecuta `scripts/check-deploy-config.mjs`, que falla si alguien publica el puerto de la API o quita `TRUST_PROXY`/`WEB_TRUSTED_PROXY_HOPS` (también en el perfil de pruebas), y las pruebas de `scripts/deploy/bootstrap.test.mjs`.

## Arranque rápido (un comando)

Para ejecutar todo el sistema en un servidor tuyo. **Empieza siempre por `staging`**: es el único entorno donde el asistente de pasarelas (`/admin/gateways/connect`) puede crear cuentas con claves de sandbox (ver "Entorno de pruebas (staging)" más abajo). Lo que solo puedes hacer tú está en la lista del final de esa sección.

1. **Qué comprar.** Cualquier VPS con Ubuntu 24.04 LTS y 2 GB de RAM (por ejemplo Lightsail en Sídney, como en el resto de la guía), con IPv4 fija, y un dominio o subdominio (por ejemplo `staging.tudominio.com.au`). Cortafuegos: abre solo 22, 80 y 443.
2. **DNS.** Un registro `A` del nombre hacia la IP del servidor. *Solo para ensayos, sin dominio:* usa `<ip-con-guiones>.sslip.io` (para la IP `203.0.113.10`, `203-0-113-10.sslip.io`): Caddy consigue un certificado real para ese nombre. No lo uses para nada que vayan a ver clientes.
3. **Docker y código.** Instala Docker Engine y el plugin Compose (paso 2 de "Pasos") y `git clone` del repositorio en `/opt/marathon-trips`; anota el commit.
4. **Ejecutar.** Desde la raíz del repositorio:
   `bash scripts/deploy/bootstrap.sh --domain staging.tudominio.com.au --env staging`
   Con `--dry-run` solo cuenta lo que haría. El script crea `deploy/staging.env` si no existe (modo 600, claves generadas con `openssl rand -base64 32`, **sin mostrarlas**), levanta la base, crea los roles, construye, aplica las migraciones (servicio `migrate`) y arranca todo, espera a que esté sano e imprime los pasos siguientes. Se niega con `localhost`, una IP o `http://`, y nunca sobrescribe un `.env` existente. Se puede repetir sin riesgo. La primera construcción tarda varios minutos.
5. **Guarda `deploy/staging.env` fuera del servidor y compruébalo, antes de crear el primer owner.** Desde tu ordenador: `scp <usuario>@<servidor>:/opt/marathon-trips/deploy/staging.env .`; luego `sha256sum deploy/staging.env` en el servidor y `sha256sum staging.env` en tu ordenador (en Mac, `shasum -a 256 staging.env`). **No sigas hasta que los dos números coincidan.** Mete el archivo en tu gestor de contraseñas como adjunto y bórralo del disco. Desde el paso siguiente hay datos que dependen de esas claves: qué se pierde con cada una está en "Claves del servidor".
6. **Primer owner.** `docker compose --env-file deploy/staging.env -f deploy/docker-compose.prod.yml -f deploy/docker-compose.staging.yml exec api pnpm api:cli staff:create --email <tu correo> --owner` imprime un enlace de un solo uso: ábrelo y configura contraseña y autenticador. Después, enciende los interruptores (sección "Primer arranque: interruptores").
7. **Qué comprobar.** `https://<dominio>/` responde con certificado válido y `http://` redirige a `https://`; `docker compose ... ps` con db, api y web `healthy`; entras en `/admin`; desde fuera `curl -m 5 http://<IP>:4000/health` falla.

Para producción el comando es el mismo con `--env production --i-understand-production` (y los pasos 5 a 10 de "Pasos" que el script no hace: copias, restauración probada, `userland-proxy`). El script lo exige porque producción **no tiene modo real de pagos todavía** y su asistente de pasarelas no crea cuentas de prueba.

## Entorno de pruebas (staging)

`APP_ENV=staging` es el entorno donde se ensayan las pasarelas. Qué cambia respecto a producción (verificado en el código, `docs/plans/14.1-deploy-bootstrap.md`):

- **Asistente de pasarelas.** En producción el entorno solo cuenta dinero real y rechaza cuentas de prueba, así que el asistente no crea ninguna. En `staging` sí: se conectan con **claves de sandbox, nunca claves reales**. No hay modo real en ningún entorno (la base solo acepta `mode = 'test'`) ni se puede activar uno que no esté `verified`.
- **Sin simulador.** El simulador de pagos solo existe en desarrollo, pruebas y CI: en `staging` hacen falta las claves de sandbox de cada pasarela (guía de cada una en el asistente). Conectar un sandbox aquí sirve para ensayar; **no** convierte un adaptador en `verified` (eso exige `test:sandbox` y un PR revisado).
- **Correo.** `MAIL_MODE=catch` fijo: no sale ningún correo a personas reales (la API ignora `live` fuera de producción y descarta los destinatarios que no estén en `MAIL_DEV_ALLOWLIST`). Lo que sí se envía va a un buzón interno (ver "Leer el correo de staging"). Los webhooks salientes solo van a los orígenes de `WEBHOOK_DEV_ALLOWLIST`.
- **Seguridad igual que producción.** Cookies `Secure`, todas las claves obligatorias (las de desarrollo se rechazan), `WEB_ORIGIN` con `https://`, puerto 4000 sin publicar, `TRUST_PROXY` y `WEB_TRUSTED_PROXY_HOPS` heredados. `pnpm lint` lo comprueba.
- **Sin datos de demostración ni owner de demostración**: el primer owner se crea con `staff:create`.
- **Webhooks.** Las pasarelas necesitan una URL pública por HTTPS. En `staging` la API publica su dirección como `https://<dominio>/api` y `deploy/Caddyfile.staging` envía a la API **solo** `/api/payments/webhooks/*` (el proxy `/api` de la web no reenvía las cabeceras de firma). La URL que enseña el asistente al crear la cuenta es la que se pega en el proveedor. Producción todavía no tiene esa ruta: es parte de la tarea del modo real.
- **Copias.** No son obligatorias en `staging` (el monitor no avisa de `backup_unknown`); los datos de pruebas se pueden perder.

Para cambiar de `staging` a `production` en el mismo servidor, no reutilices la base ni el `.env`: usa otro servidor o borra los volúmenes a conciencia (`docker compose ... down -v` destruye los datos).

### Leer el correo de staging

El override añade un servicio `mail` (Mailpit `v1.34.0`): ahí llegan los enlaces de entrada, avisos y demás correos de `staging`. **No publica ningún puerto y Caddy no tiene ruta hacia él**, así que desde Internet no existe; se lee con un túnel SSH. Solo reciben correo las direcciones de `example.test` y `example.com` (la lista por defecto): para probar como cliente, regístrate con, por ejemplo, `ana@example.test`.

1. En el servidor, mira la IP interna del buzón (cambia si el contenedor se recrea):
   `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' marathon-trips-staging-mail-1`
2. En tu ordenador, abre el túnel con esa IP y déjalo abierto:
   `ssh -N -L 8025:<IP del buzón>:8025 <usuario>@<servidor>`
3. Abre `http://localhost:8025` en el navegador. El enlace de entrada se abre en la web de `staging` normal.

El buzón guarda como mucho 200 mensajes y se vacía al recrear el contenedor. Quien pueda entrar al servidor por SSH puede leerlo, así que no uses en `staging` datos de personas reales.

### Lo que solo puede hacer Oscar

1. Comprar o abrir el servidor y el dominio (o usar el nombre `sslip.io` para ensayar) y crear el registro DNS.
2. Instalar Docker y ejecutar `scripts/deploy/bootstrap.sh`; el repositorio nunca lo ha ejecutado contra Docker, Caddy ni Let's Encrypt reales.
3. Guardar `deploy/<env>.env` fuera del servidor, comprobar la copia y, después, crear el primer owner con `staff:create`.
4. Crear las cuentas de sandbox de cada pasarela y aceptar sus condiciones (el asistente solo enlaza); pegar las claves de sandbox en el panel y la URL del webhook en el proveedor.
5. Para producción: copias de seguridad con restauración probada, correo real (SMTP), `userland-proxy`, la aprobación escrita de cada proveedor y la tarea del modo real (que hoy no existe).

## Antes de empezar

- Un dominio propio y acceso a sus DNS.
- Una cuenta de AWS (la crea Oscar) y un servidor Lightsail Linux, Ubuntu LTS, 2 GB, región Sídney (`ap-southeast-2`), con IPv4 estática.
- Antes de abrir producción a clientes hay que **contratar un proveedor de correo (SMTP)**: sin él no llegan los enlaces de entrada. El proyecto no trae ninguno (ver "Correo"). Hasta entonces `MAIL_MODE=catch` y no sale ningún correo.
- Primero un entorno de pruebas (otro servidor pequeño o el mismo con un dominio de pruebas), como pide la "Revisión de Oscar" de la fase 8.

## Pasos

1. **Servidor.** Crea la instancia, asigna la IP estática y en el cortafuegos de Lightsail abre solo 22 (SSH, limitado a tu IP si puedes), 80 y 443. **No abras el 4000, el 3000 ni el 5432.** Actualiza el sistema: `sudo apt update && sudo apt full-upgrade -y`, y activa las actualizaciones de seguridad automáticas (`unattended-upgrades`).
2. **Docker.** Instala Docker Engine y el plugin Compose desde el repositorio oficial de Docker (https://docs.docker.com/engine/install/ubuntu/). Comprueba `docker compose version`.
3. **DNS.** Crea un registro `A` del dominio hacia la IP estática. Caddy no podrá obtener el certificado hasta que resuelva.
4. **Código.** `git clone` del repositorio en `/opt/marathon-trips` y `git checkout` de la etiqueta o commit que se despliega (anota cuál).
5. **Variables.** `cp deploy/production.env.example deploy/production.env`, `chmod 600 deploy/production.env` y rellena todo. Genera cada secreto con `openssl rand -base64 32`; `APP_ENCRYPTION_KEY` debe ser exactamente base64 de 32 bytes. Las tres contraseñas de la base van dentro de una URL: usa `openssl rand -base64 32 | tr -d '\n=' | tr '+/' '-_'` para que no lleven `/` ni `+` (el script de arranque rápido ya lo hace). `WEB_ORIGIN` es `https://` + `SITE_ADDRESS`; se usa al construir la imagen de la web (canónicas, Open Graph, hreflang y JSON-LD de las páginas estáticas) y al ejecutarla, así que fíjala antes del primer `up --build` y, si la cambias, reconstruye con `up -d --build`. Nunca `localhost` ni `http://`. La dirección pública de la API (`API_BASE_URL`) no se escribe: el compose pone `https://SITE_ADDRESS/api`, y de ella sale la baja en un clic del correo de marketing; fuera de desarrollo la API no arranca sin una `https://`. Los límites de `production.env.example` llegan a la API (vacíos: su valor por defecto); se aplican con `up -d`. **Idiomas (12.1):** no hay variable. `es-ES` está apagado por defecto y lo enciende o apaga un owner en el panel (`/admin/settings/languages`, con el código del autenticador), sin reconstruir nada: la web lo ve al momento (si la purga falla, en 30 s el proxy y el mapa del sitio, y las páginas ya generadas en un minuto más su primera visita). Enciéndelo solo tras la revisión por un hablante nativo. Si un `production.env` antiguo aún tiene una línea `ENABLED_LOCALES`, ya no hace nada (`--env-file` solo rellena las variables que nombra el compose, y el compose ya no la nombra): bórrala para no confundirte.
6. **Guarda `deploy/production.env` fuera del servidor y compruébalo, antes de arrancar nada.** Desde tu ordenador: `scp <usuario>@<servidor>:/opt/marathon-trips/deploy/production.env .`; luego `sha256sum deploy/production.env` en el servidor y `sha256sum production.env` en tu ordenador (en Mac, `shasum -a 256 production.env`). **No sigas hasta que los dos números coincidan.** Mete el archivo en tu gestor de contraseñas como adjunto y bórralo del disco. Repítelo cada vez que cambies el archivo. Desde el paso siguiente hay datos que dependen de esas claves: qué se pierde con cada una está en "Claves del servidor".
7. **Base de datos.** Arranca solo la base y crea los roles con las contraseñas reales (no las `_dev`). Pega el bloque entero, **con los paréntesis**: así las contraseñas se cargan sin escribirlas en comandos y no se quedan en la terminal (lo que hay en la terminal manda sobre `--env-file`):
   ```
   (
     docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml up -d --wait db
     set -a; . deploy/production.env; set +a
     docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml exec -e MT_OWNER_PASSWORD -e MT_APP_PASSWORD db psql -U postgres -v ON_ERROR_STOP=1 -d postgres -f /db-init-prod.sql
   )
   ```
   Es repetible sin riesgo.
8. **Arrancar todo.** `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml up -d --build`. Antes de la API se ejecuta una vez el servicio `migrate`, que aplica las migraciones como `mt_owner` y termina; la API solo arranca si ha terminado bien, no tiene la contraseña de `mt_owner` y **no** carga datos de demostración con `APP_ENV=production`.
9. **Comprobar.** `docker compose ... ps -a migrate` dice `Exited (0)` (si no, sección "Si falla la migración"); `docker compose ... ps` con todos los servicios `healthy`; `https://<dominio>/` responde con certificado válido; `http://` redirige a `https://`.
10. **Antes de abrir al público:** prepara las copias, haz una copia a mano y **prueba la restauración** (sección "Copias de seguridad y restauración"). Sin una restauración probada en este servidor, no abras la web.

## Claves del servidor

Están en `deploy/production.env` (o `deploy/staging.env`), salvo las dos últimas filas. "Perderla" es que ya no exista en ningún sitio; "cambiarla" es poner otra sin seguir los pasos de su fila. **Antes de cambiar nada, busca la antigua en tu copia guardada**: volver a ponerla lo arregla todo.

| Clave | Qué protege | Qué deja de funcionar si se pierde o se cambia | Qué se puede recuperar y cómo | Qué no se recupera |
|---|---|---|---|---|
| `APP_ENCRYPTION_KEY` | Lo que se guarda cifrado: autenticadores del personal y de los clientes, credenciales de las pasarelas, secretos de los webhooks salientes, cuenta de destino de los reembolsos manuales pendientes | Entrar con el código del autenticador (sale un error), cobrar, devolver y consultar en las pasarelas, comprobar sus avisos, enviar webhooks, ver a qué cuenta va un reembolso manual | Ver "Si se pierde la clave de cifrado", abajo. Para cambiarla sin perder nada: "Cambiar la clave de cifrado" | Los secretos ya guardados, sin la clave que los cifró |
| `APP_ENCRYPTION_KEY_PREVIOUS` | Solo durante un cambio: lo que aún no se ha pasado a la clave nueva | Lo que siga necesitándola, igual que en la fila anterior | Volver a ponerla con su número. `keys:status` dice cuándo sobra | Nada, si la guardaste fuera del servidor |
| `AUTH_HMAC_KEY` | Las huellas de los códigos de recuperación, las claves de API y las direcciones de webhook de las pasarelas; y los contadores de intentos de entrada | Los códigos de recuperación, todas las claves de API y las direcciones que diste a las pasarelas: **sus avisos dejan de entrar**. Los contadores de intentos vuelven a cero. Los autenticadores siguen valiendo | No hay cambio sin corte: solo si se ha filtrado. Pasos en "Cambiar `AUTH_HMAC_KEY`", abajo | Ninguna de esas huellas se puede recalcular: hay que emitir todo de nuevo |
| `EMAIL_HASH_KEY` | La lista de quien se dio de baja del correo, rebotó o se quejó; el consentimiento de marketing guardado por dirección; los enlaces de baja | **Quien dijo que no podría volver a recibir correo.** Se pierden también los rebotes y las quejas, que son lo que para incluso los avisos de servicio. Los enlaces de baja de los correos ya enviados dejan de valer | **Con datos reales, no la cambies**; si se ha filtrado, pide antes la tarea que lo resuelva. Si ya se perdió: "Si se pierde `EMAIL_HASH_KEY`", abajo | Las bajas guardadas solo por dirección, y las de personas ya borradas: solo queda la huella y no sabemos de quién es |
| `FILE_SIGNING_KEY` | Enlaces firmados a archivos, de 24 horas como máximo | Los enlaces ya emitidos | No hace falta: cámbiala y `up -d` | Nada |
| `SMTP_PASSWORD` | La cuenta del proveedor de correo | No sale ningún correo (tampoco los enlaces de entrada) | Pide o cambia la contraseña en el proveedor, ponla aquí y `up -d`; después, "Después de una caída del proveedor de correo" | Nada |
| `POSTGRES_ADMIN_PASSWORD`, `MT_OWNER_PASSWORD`, `MT_APP_PASSWORD` | La base de datos | La API, las migraciones y las copias no conectan | **Cambiar el archivo no basta**: `docker compose ... exec db psql -U postgres` (dentro del contenedor no pide contraseña) y `\password mt_app`, `\password mt_owner` o `\password postgres`, con el mismo valor que en el archivo, sin `/` ni `+` | Nada, si tienes el servidor |
| `/opt/mt-secrets/backup-passphrase` (**no está en el `.env`**, solo su ruta) | Todas las copias de seguridad | Abrir las copias hechas con ella | Crea otra y haz una copia nueva enseguida | **Ninguna copia anterior se puede abrir nunca** |
| `/opt/mt-secrets/rclone.conf` (**no está en el `.env`**, solo su ruta) | El acceso al almacén de las copias | Subir y traer copias | Crea otra clave de aplicación en el almacén y repite `rclone config` | Nada |

Cambiar cualquiera de ellas no cierra la sesión de nadie. `pnpm lint` comprueba que cada clave que lee la aplicación tiene aquí su fila.

### Si se pierde la clave de cifrado

- **Personal:** `staff:reset` a cada persona. Un código de recuperación todavía deja entrar, pero no abre las acciones protegidas.
- **Clientes con verificación en dos pasos:** con un código de recuperación entran y pueden quitarla ellos mismos desde su página de seguridad. Si no lo tienen, `customer:2fa-reset` (7 días).
- **Cuentas de pasarela: hoy no hay una salida completa.** Las credenciales no se pueden volver a escribir en la misma cuenta. Mientras tanto: pausa la cuenta; consulta y devuelve los cobros antiguos desde el panel de la propia pasarela; en staging, conecta otra cuenta para los cobros nuevos (en producción el asistente todavía no crea cuentas). La antigua se queda, pausada o retirada, y no se puede archivar mientras tenga reembolsos abiertos.
- **Cuenta de transferencias bancarias:** crea otra con `payments:manual-account` y retira la antigua.
- **Webhooks salientes:** borra cada uno y créalo de nuevo. Rotar el secreto no basta: durante 24 horas se seguiría usando también el antiguo.
- **Reembolsos manuales pendientes: mira primero el banco.** Si el dinero **ya salió**, confirma el reembolso con la referencia del banco (no necesita la clave). Solo si **no salió**, cancélalo, haz otro y pide los datos otra vez. Cancelar uno que ya salió es pagar dos veces.

### Cambiar la clave de cifrado

Sirve cuando `APP_ENCRYPTION_KEY` se ha podido filtrar, o por costumbre. No se pierde nada y la web sigue abierta. La API lee con la clave nueva y con la anterior, pero solo guarda con la nueva; una orden pasa lo guardado de una a otra.

Cada clave lleva un **número**. La primera es la 1. **La siguiente es siempre uno más que el más alto que hayas usado nunca**, aunque deshicieras aquel cambio. Apunta en tu gestor de contraseñas cada clave con su número y las fechas en que se usó.

`dc` es la abreviatura de "Actualizaciones".

0. **Abre una terminal nueva** y define `dc`. Si en la que tienes se cargó alguna vez el `.env`, sus valores mandarían sobre el archivo.
1. **Copia de seguridad:** `dc --profile tools run --rm backup`, hasta ver `backup: ok`.
2. **Edita `deploy/production.env`** (en staging, `deploy/staging.env`). Ejemplo del primer cambio:
   - `APP_ENCRYPTION_KEY_PREVIOUS=` la clave que hay ahora, y `APP_ENCRYPTION_KEY_PREVIOUS_VERSION=1`, su número.
   - `APP_ENCRYPTION_KEY=` una nueva (`openssl rand -base64 32`), y `APP_ENCRYPTION_KEY_VERSION=2`.
3. **Guarda el archivo fuera del servidor y compara `sha256sum`**, como en el primer arranque, antes de seguir: en cuanto arranque, lo nuevo dependerá de la clave nueva.
4. **Comprueba antes de reiniciar.** Las dos órdenes solo leen, en un contenedor aparte, mientras la web sigue con la clave de antes:
   ```bash
   dc run --rm --no-deps api pnpm api:cli config:check
   dc run --rm --no-deps api pnpm api:cli keys:status
   ```
   La segunda enseña los números de versión (deben ser los que acabas de escribir) y termina con una de estas líneas:
   - `The previous key is still needed by N secret(s). All of them can be read.` (código 3): **es lo que se espera. Sigue.**
   - `Nothing needs a previous key.` (código 0): no había nada guardado. Sigue.
   - `STOP: N secret(s) cannot be read with the configured keys.` (código 4): **no sigas**; nada ha cambiado todavía. Casi siempre es que la clave anterior está mal copiada. (Si ya tenías una cuenta de pasarela ilegible: "La única excepción al `STOP`".) Si reiniciaras así, en minutos se desactivarían webhooks y se agotarían intentos de reembolso.
5. **Reinicia:** `dc up -d`.
6. **Pasa lo guardado a la clave nueva:** `dc exec api pnpm api:cli keys:reencrypt`. Se puede cortar y repetir; repítela si no termina en `Nothing needs a previous key`. Si alguien del personal estaba dándose de alta en ese instante, puede ver una vez que el enlace no vale: que lo intente otra vez con el mismo.
7. **Quita la anterior:** cuando `dc exec api pnpm api:cli keys:status` diga `Nothing needs a previous key`, borra las dos líneas `_PREVIOUS`, `config:check`, `dc up -d`, y guarda el archivo fuera otra vez.
8. **No tires la clave antigua.** Fuera del servidor, consérvala hasta que ya no exista ninguna copia de seguridad anterior al paso 6 (14 en el servidor, y las del almacén según su regla): restaurar una de ellas la necesita ("Restaurar de verdad", paso 4).

- **Deshacerlo:** intercambia la clave actual y la anterior, cada una con su número, y repite desde el paso 3.
- **Si la clave se filtró junto con una copia de la base, esto no basta:** quien tenga las dos cosas puede leer lo que había en esa copia. Cambia además los secretos: las claves en cada pasarela, el autenticador de cada persona (`staff:reset`) y los secretos de los webhooks.
- **Si en algún momento se cambió la clave sin cambiar el número**, hay secretos de dos claves con el mismo número y `keys:status` dice `STOP` aunque una parte se lea. Hacen falta las dos claves. Pon `JOBS_WORKERS=off`, una tercera clave como actual con el número libre siguiente, y haz los pasos 3 a 6 **dos veces**, cada una con una de las dos antiguas como anterior (las dos con su mismo número). La primera vuelta pasa los que puede leer y no toca el resto; aquí el `STOP` del paso 4 y el de la primera vuelta son normales. Al terminar la segunda debe decir `Nothing needs a previous key`. Quita `JOBS_WORKERS=off`.
- **Si ya tenías una cuenta de pasarela ilegible para siempre**, las órdenes terminan en `STOP` aunque todo lo demás esté bien: mira "La única excepción al `STOP`", abajo.
- El monitor avisa con `secrets_on_previous_key` (cambio sin terminar) y `secrets_unreadable`, como mucho una hora después; la API lo escribe también al arrancar.

### La única excepción al `STOP`

`STOP` significa no seguir. Hay un solo caso en que se puede: **una cuenta de pasarela cuya clave se perdió**. Las cuentas no se borran, así que `keys:status` la señalará siempre. Cuando la pierdas, apunta sus identificadores junto a tus claves: `dc exec db psql -U postgres -d marathon_trips -c 'SELECT id, "displayName", status FROM provider_accounts'`.

Antes de seguir con un `STOP`, comprueba **las tres cosas** en lo que ha escrito `keys:status`:

1. Cada línea `cannot be read` empieza por `provider_accounts.` y lleva uno de los identificadores **que ya tenías apuntados** (dos líneas por cuenta como mucho). Ninguna otra línea, ni de otra tabla ni de otra cuenta.
2. Las demás tablas dicen `0 unreadable`.
3. Esas cuentas están pausadas, retiradas o archivadas.

Si se cumplen las tres, trata el resultado como si no hubiera `STOP`: en el paso 4 de un cambio de clave, sigue; en el 7, puedes quitar la anterior si además todas las tablas dicen `0 under the previous key`; al actualizar y al restaurar, sigue. **Si falla una sola, no sigas**: es una clave equivocada o un secreto dañado.

### Cambiar `AUTH_HMAC_KEY`

Solo si se ha filtrado: hay un corte. En este orden:

1. Copia de seguridad, clave nueva en el archivo, guárdalo fuera y `up -d`.
2. **Después de ese `up`**, no antes, genera otra dirección de webhook para cada cuenta en **Payment gateways** y ponla en la pasarela. Una generada antes dependería de la clave antigua.
3. Desde el panel de cada pasarela, reenvía los avisos perdidos entre medias. En **Payment checks**, "Run now": **señala las diferencias y casi nunca las corrige**. Sí apunta las disputas y los reembolsos que la pasarela deshizo después de hacerlos (el dinero vuelve a la reserva y se abre una tarea). Los demás reembolsos de ese rato los arreglas tú a mano.
4. Crea de nuevo las claves de API. Personal: `staff:reset` para tener códigos de recuperación nuevos. Clientes con verificación en dos pasos: el autenticador les sigue valiendo; para tener códigos nuevos, que la quiten y la vuelvan a poner.

### Si se pierde `EMAIL_HASH_KEY`

Busca primero la antigua y vuelve a ponerla. Si no existe en ningún sitio, en este orden (sin la clave la API no arranca, y con las tareas encendidas una automatización podría escribir a quien se dio de baja):

1. En el `.env`, pon una clave nueva en `EMAIL_HASH_KEY` **y `JOBS_WORKERS=off`**. En una terminal nueva, `dc up -d`: la API arranca sin enviar nada.
2. En el panel, **Feature switches** (`/admin/flags`), apaga `module.automations`.
3. Descarta los avisos de apertura que estuvieran en cola, que también son marketing. `<hora>` es la de ahora, con zona: `dc exec api pnpm api:cli mail:discard-queued --kind alerts.package_open --before <hora> --restored-at <hora>`. Solo cuenta; mira las fechas y repítela añadiendo `--i-have-checked-the-time --apply`. Antes de aplicar, ejecútala una vez sin `--kind` y sin `--apply` para ver qué más hay en cola: este paso solo descarta los avisos de apertura. Si responde `--before is after the restore` (una base restaurada con `restore.sh`), usa en `--before` la hora que imprime; lo que se puso en cola después de ella no se puede descartar. Si descartó algo, `mail:retry-failed` salta desde entonces los fallidos anteriores, salvo con `--include-before-restore`.
4. Borra `JOBS_WORKERS=off` y `dc up -d`.

Desde entonces no envíes marketing ni abras plazas de viajes para los que alguien pidió un aviso de apertura. Déjalo así hasta que hayas vuelto a recoger la decisión de cada persona. Las bajas de quien sigue siendo cliente se ven en su ficha si quedaron anotadas con el cliente; las demás no se pueden saber.

## Correo (SMTP) en producción

Lo contratas tú; el repositorio no crea cuentas ni incluye claves. Con los datos que dé el proveedor, rellena en `deploy/production.env`:

| Variable | Qué es |
|---|---|
| `SMTP_HOST`, `SMTP_PORT` | Servidor y puerto |
| `SMTP_TLS` | `starttls` (normalmente 587; si el servidor no ofrece STARTTLS, el envío falla, nunca va en claro) o `implicit` (normalmente 465) |
| `SMTP_USER`, `SMTP_PASSWORD` | Credenciales. Si la contraseña lleva `$`, ponla entre comillas simples |
| `MAIL_FROM` | Remitente, de un dominio que el proveedor acepte |
| `MAIL_MODE` | `live` para enviar de verdad (solo cuenta con `APP_ENV=production`) |

Con `MAIL_MODE=live`, la API no arranca si falta host, usuario o contraseña, si `SMTP_TLS` es `none` o si `MAIL_FROM` está vacío o usa un dominio reservado (`example.test`, `example.com`...); el registro dice qué variable, nunca su valor. El certificado del servidor se verifica siempre. Si un envío falla, la fila del correo guarda `smtp_send_failed` y el monitor lo cuenta. Comprueba el envío pidiendo un enlace de entrada a una dirección tuya, con `auth.customer_sign_in` encendido (ver "Primer arranque: interruptores").

### Después de una caída del proveedor de correo (tarea 24.2)

Cada correo se reintenta solo durante unas 12 horas si el servidor no responde, contesta «prueba más tarde» (4xx) o rechaza nuestra cuenta: cualquier 5xx al saludar, al entrar o sobre el remitente (MAIL FROM), y sobre el destinatario o el mensaje los códigos de política, autenticación, remitente o cuota (5.7.x, incluido siempre 5.7.1 diga lo que diga su texto, 5.1.7, 5.1.8, 5.4.5, 5.5.3). Un 5.2.2 (buzón lleno) es del destinatario solo si la respuesta entera es una frase conocida de buzón lleno; con cualquier añadido se trata como fallo de nuestra cuenta, igual que en la duda. Consecuencia aceptada: si el servidor del destinatario rechaza por su política con 5.7.1, se reintenta durante esas 12 horas y en el panel aparece como fallo de nuestra cuenta. No se reintenta: ese buzón lleno ni cualquier otro 5xx sobre el destinatario o el mensaje (`smtp_refused`, en el panel «The address or the message was refused»), ni lo que quizá ya llegó (`smtp_unconfirmed`). Si tu proveedor rechaza la cuenta o el dominio con otro código, quedará como `smtp_refused`: arregla la cuenta y reenvíalo desde la lista del panel, uno a uno. Los avisos automáticos y plantillas propias solo tienen 5 intentos en unos minutos, y los enlaces y códigos de acceso solo mientras valen: si caducan sin haber salido quedan como `expired` con el motivo del fallo y el monitor los cuenta en `mail_failed`. Una caída corta no pide nada. La entrega es «al menos una vez»: en casos raros (el proceso se reinicia justo al enviar, o no se puede anotar el resultado) alguien puede recibir un correo repetido, como mucho dos copias de más; después queda como `smtp_unconfirmed` para que lo mires. Un correo que quizá salió y ya está fuera de plazo también queda así, no como «demasiado tarde», aunque entretanto lo hayas vuelto a enviar. Si la caída duró más, o el monitor muestra `mail_failed`: arregla la causa y vuelve a enviar lo fallido. Primero mira qué se haría, sin cambiar nada: `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml exec api pnpm api:cli mail:retry-failed --since <AAAA-MM-DD del inicio> --dry-run` (una fecha sola empieza a las 00:00 de Brisbane; también admite fecha y hora con zona, y la orden imprime el instante usado; una fecha u hora que no existe se rechaza); si cuadra, repítelo sin `--dry-run`. No sale nada fuera de plazo (quedan como `expired`) ni a direcciones bloqueadas. La orden deja sin tocar, y dice por qué: lo que el proveedor rechazó (`smtp_refused`); lo que quizá ya llegó (`smtp_unconfirmed`: el servidor dejó de contestar después de recibirlo); y los avisos automáticos y plantillas propias, salvo que nombres cada tipo con `--kind <tipo>`. Todo eso se revisa en el panel, en «Failed emails» (se puede filtrar por motivo). Un enlace de pago que quizá llegó no se reenvía: manda uno nuevo desde la reserva. El permiso (`platform.mail.resend`) lo tiene el propietario; dáselo en «Roles» a quien lleve las comunicaciones. Si una aprobación llegó tarde, aparece una tarea para alargar el plazo de esa reserva.

## Obligatorio: IP real del cliente y puerto 4000 (de `docs/done/0.3.md`)

Sin esto, el límite de intentos de entrada cuenta a todo el sitio junto (la API solo vería la web), y un cliente podría falsificar su IP si pudiera llegar a la API.

- **Puerto 4000 sin publicar.** En `docker-compose.prod.yml` la API no tiene `ports`; solo Caddy publica 80 y 443. Comprobación: `docker compose ... ps` no muestra `0.0.0.0:4000`, y desde fuera `curl -m 5 http://<IP>:4000/health` falla.
- **`TRUST_PROXY` (API).** Vale `uniquelocal`: la API confía en `X-Forwarded-For` solo de una dirección de red privada, que es el contenedor `web`. No pongas `true`.
- **`WEB_TRUSTED_PROXY_HOPS` (web).** Vale `1` con este montaje, porque delante de la web hay un solo proxy (Caddy), que sustituye el `X-Forwarded-For` del navegador por la dirección real. Si se añade otro proxy delante (por ejemplo Cloudflare), el valor pasa a `2`; si se quita Caddy, hay que revisarlo. Un valor mayor que los proxies reales permitiría falsificar la IP; uno menor la dejaría sin informar.
- **Docker no debe tapar la IP (tarea 8.5, hallazgo S-04).** Con el proxy de espacio de usuario de Docker (`userland-proxy`, el que usa por defecto para IPv6 si `ip6tables` está apagado), Caddy ve la puerta de enlace de la red de Docker (`172.x.0.1`) como cliente de **todos** los visitantes, y el límite de intentos se reparte entre todos: unos pocos intentos fallidos bloquean la entrada del personal durante un minuto. Antes de abrir: en `/etc/docker/daemon.json` pon `{ "userland-proxy": false, "ip6tables": true }` (Docker 27 o posterior; o bien no publiques IPv6) y reinicia Docker; como alternativa, Caddy con `network_mode: host`.
- **Comprobación en el servidor** (con la entrada de personal ya creada): navega por la web desde tu móvil (IPv4 y, si tienes, IPv6) y abre `https://<dominio>/api/admin/system/status`: `clientIp.privateAddressRequests` debe seguir en 0 y `reasons` no debe contener `client_ip_private`. Si aparece, la IP real se está perdiendo: revisa el punto anterior, `TRUST_PROXY` y `WEB_TRUSTED_PROXY_HOPS` (la API además lo avisa en `docker compose logs api` como `client_ip_private`, como mucho cada diez minutos). Después, desde dos conexiones con IP distinta, haz más de `AUTH_RATE_LIMIT_PER_MINUTE` intentos fallidos de entrada desde una; la otra debe seguir pudiendo intentarlo.
- **Pruebas automáticas:** `node scripts/check-deploy-config.mjs` (parte de `pnpm lint`) comprueba la configuración, y `apps/api/test/security/client-ip.test.ts` la cadena Caddy → web → API con la configuración de `deploy/`, incluido el caso de la puerta de enlace de Docker. El comportamiento con el Docker y el Caddy reales solo se ve en el servidor: es la comprobación de arriba.

## Primer administrador

El primer acceso se crea por la línea de comandos de la tarea 0.3 (alta de personal por enlace de un solo uso); consulta `docs/done/0.3.md`. El seed de demostración no se ejecuta en producción.

## Primer arranque: interruptores (tarea 23.7)

En una base nueva **los interruptores que necesita una web abierta están apagados** y ninguno de ellos se enciende solo. La única excepción entre todos: fuera de producción (`APP_ENV` distinto de `production`, por ejemplo staging) la API crea `docs.public_api` encendido al arrancar. Antes de que lleguen clientes, entra en el panel como owner, abre **Feature switches** (`https://<dominio>/admin/flags`) y enciende:

| Interruptor | Sin él |
|---|---|
| `auth.customer_sign_in` | Los clientes no pueden entrar: no pueden enviar una solicitud de reserva, ver su reserva, pagar el saldo desde su cuenta ni descargar sus documentos. La web solo les enseña un mensaje genérico. |

Los enlaces de entrada llegan por correo, y no se pueden pedir con el interruptor apagado. Orden:

1. Configura el correo (sección "Correo"; en staging ya va al buzón interno, ver "Leer el correo de staging").
2. Enciende `auth.customer_sign_in`.
3. En la web, pide un enlace de entrada a una dirección tuya (en staging, una `@example.test`) y comprueba que llega.
4. Si no llega, apaga el interruptor, corrige el correo y repite.

Mientras falte algún interruptor necesario, el panel lo avisa en la página de inicio y en la de interruptores.

Los demás no hacen falta para vender y se encienden solo si quieres esa función: verificación en dos pasos de clientes, documentación pública de la API, vídeos en las páginas de carreras (primero la política de privacidad debe nombrar a los proveedores) y los módulos (`module.*`). `platform.maintenance` debe estar apagado.

## Copias de seguridad y restauración (tarea 8.6)

**Qué se copia:** la base de datos (una instantánea coherente con `pg_dump`, aunque la web esté recibiendo escrituras) y los archivos subidos (volumen `filedata`). **No** se copian los certificados de Caddy (se vuelven a emitir solos) ni `deploy/production.env` ni la contraseña de las copias: esos secretos los guardas tú en un gestor de contraseñas. Un paquete cifrado sin su contraseña no se puede abrir, y sin la `APP_ENCRYPTION_KEY` de la fecha de la copia los secretos restaurados no se leen ("Claves del servidor").

**Cómo es una copia:** un solo archivo `mt-backup-<fecha>.tar.enc` (AES-256) con la base, los archivos y un `MANIFEST` con sumas de comprobación y el número de filas de cada tabla. Se guarda en el volumen `backups`, se sube fuera del servidor y deja `last-backup.json`, que lee el monitor. Al lado de cada paquete se guarda, cifrado igual y en el mismo destino, `mt-lists-<fecha>.tar.enc`: la lista de datos personales borrados y la de imágenes retiradas hasta ese momento (solo identificadores, motivo y sumas de las imágenes; ningún dato personal). Sirve para repetirlos después de restaurar una copia anterior. Si cualquier paso falla, el script termina con error y **no** actualiza ese archivo (el monitor avisará a las 26 horas). Se conservan 14 copias (paquetes y listas) en el servidor; cuántas se conservan fuera lo decide la regla de ciclo de vida del almacén.

### Preparar (una vez, lo haces tú)

1. **Almacén externo.** Cualquier servicio compatible con `rclone` (Backblaze B2, cualquier S3...). Crea un depósito privado y una clave de aplicación **solo para ese depósito**, que pueda escribir y listar y, si el servicio lo permite, no borrar. En el depósito, activa una regla de ciclo de vida (por ejemplo, conservar 60 días). La cuenta y el depósito los crea Oscar; el repositorio solo trae marcadores (`b2:example-bucket/marathon-trips`).
2. **Configuración de rclone** en el servidor, fuera del repositorio: `rclone config` en tu ordenador, y copia el archivo a `/opt/mt-secrets/rclone.conf` (`chmod 600`). Debe tener un remoto llamado como el de `BACKUP_REMOTE_TARGET`.
3. **Contraseña de las copias:** `mkdir -p /opt/mt-secrets && openssl rand -base64 32 > /opt/mt-secrets/backup-passphrase && chmod 600 /opt/mt-secrets/backup-passphrase`. **Guarda fuera del servidor, ahora, este archivo y `/opt/mt-secrets/rclone.conf`**, y compara `sha256sum` en los dos lados como con `production.env`. No van dentro de ese archivo (solo su ruta) ni de las copias: **sin la contraseña, ninguna copia se puede abrir nunca**.
4. En `deploy/production.env` rellena `BACKUP_PASSPHRASE_FILE`, `RCLONE_CONFIG_FILE`, `BACKUP_REMOTE_KIND=rclone` y `BACKUP_REMOTE_TARGET` (ver `deploy/production.env.example`).
5. Construye la imagen de herramientas: `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml --profile tools build backup`.

### Copia

- **A mano:** `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml --profile tools run --rm backup`. Termina con `backup: ok: mt-backup-...tar.enc (... offsite=true, encrypted=true)`. Comprueba que el archivo aparece en el depósito.
- **Cada día** (cron del servidor, `sudo crontab -e`): `30 3 * * * cd /opt/marathon-trips && docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml --profile tools run --rm -T backup >> /var/log/mt-backup.log 2>&1`.
- **Antes de actualizar** el código (sección siguiente), haz una copia a mano.
- Pérdida máxima de datos: hasta 24 horas (la copia diaria). No hay recuperación a un instante exacto (WAL); si el negocio la necesita, es una mejora aparte.

### Probar la restauración (antes de abrir al público, y una vez al mes)

Restaura la última copia del depósito en una base y un directorio **desechables** y compara. No toca la web:

1. Trae la copia con el `rclone` de la imagen de copias: `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml --profile tools run --rm -T --entrypoint rclone -v /tmp:/restore backup copyto b2:example-bucket/marathon-trips/<paquete>.tar.enc /restore/<paquete>.tar.enc` (queda en `/tmp`; trae igual su `.sha256`, si quieres la comprobación extra) o usa la del volumen `backups`.
2. Pega el bloque entero, **con los paréntesis** (cargan la contraseña de la base sin dejarla en la terminal):
   ```
   (
     set -a; . deploy/production.env; set +a   # staging: deploy/staging.env
     docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml --profile tools run --rm --entrypoint bash -e PGUSER=postgres -e PGPASSWORD="$POSTGRES_ADMIN_PASSWORD" -v /tmp:/restore backup /scripts/backup/verify-restore.sh /restore/<paquete>.tar.enc
   )
   ```
3. Debe terminar con `verify-restore: ok`. Si termina con error, **la copia no vale**: no la borres, investiga y haz otra.

Registro de la prueba hecha en la tarea 8.6 (en este repositorio, con PostgreSQL 16 local): `docs/done/8.6.md`. Las pruebas automáticas `apps/api/test/ops/backup.test.ts` repiten una restauración real en cada `pnpm test`.

### Restaurar de verdad (desastre o error grave)

Sigue los pasos en orden. En las órdenes, `DC` abrevia `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml` (en staging, `--env-file deploy/staging.env` y añade `-f deploy/docker-compose.staging.yml`). Ejecútalas desde `/opt/marathon-trips`; puedes escribir `DC() { docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml "$@"; }` una vez en la terminal.

**Qué vuelve con una copia.** La base queda como estaba cuando se hizo, hasta 24 horas antes. Por eso vuelven: el personal desactivado o reiniciado (puede entrar otra vez con su contraseña y su autenticador de entonces), los roles y permisos retirados, las claves de API revocadas, las credenciales de pasarela anteriores a un cambio y las cuentas de pasarela en su estado anterior, los webhooks salientes borrados o desactivados (con su secreto de entonces), los enlaces de pago revocados, las sesiones cerradas, los clientes borrados, las imágenes retiradas, el correo que estaba en cola (quizá ya salió) y los interruptores, ajustes, precios y contenidos de entonces.

**Qué no se puede recuperar.** Todo lo que se introdujo entre la copia y el desastre y no está en una pasarela de pago: solicitudes de reserva, clientes nuevos, cambios hechos en el panel, documentos subidos, transferencias anotadas, bajas de correo y rebotes. Los números correlativos (por ejemplo, de recibos) también retroceden y pueden repetirse. Solo se puede reconstruir a mano desde tus correos, el banco y los paneles de las pasarelas.

**Si se pierde el disco**, se pierden también los **borrados de datos personales y las retiradas de imágenes hechos después de la última copia**: las listas solo llegan hasta esa copia, y el registro de la API vive en el contenedor y desaparece con él. Se pierden igual las **bajas de correo y los rebotes** de ese hueco: esas personas vuelven a constar como suscritas. No hay forma de saber después qué personas o qué imágenes eran, así que vuelven como estaban. Valorar las consecuencias (obligaciones de privacidad, una queja de un fotógrafo) es cosa tuya. Por eso conviene hacer una copia a mano justo después de cada borrado o retirada.

Hay dos casos y los pasos son los mismos salvo donde se indica: **el mismo servidor** (el disco sigue ahí) y **un servidor nuevo** (se perdió el anterior; es para lo que se guardan las copias fuera).

**Antes de cualquier `up`, dos cosas.** Cada `up` de estos pasos ejecuta `migrate`, que pone la base restaurada al día **con el código que tengas puesto y construido**: si restauras para volver a una versión anterior, haz antes `git checkout` de esa versión y `DC build`. La API no migra y **no arranca si la base va atrasada** (`Refusing to start` en `DC logs api`). Y en Compose **lo que está exportado en la terminal manda sobre `--env-file`**: carga `production.env` solo entre paréntesis, como en el paso 3; si ya lo cargaste en esta terminal, ábrete otra (si no, el `JOBS_WORKERS=off` del paso 4 podría no tener efecto).

0. **Solo en un servidor nuevo: prepara lo mínimo.** De la sección "Pasos", haz el 1 (servidor), el 2 (Docker), el 4 (código, la misma versión que tenías), el 5 (variables) y el 7 (base y roles). **Todavía no** hagas el 3 (DNS) ni el 8 (arrancar todo). En el 5 usa tu copia de `deploy/production.env`: con otra `APP_ENCRYPTION_KEY` u otra `EMAIL_HASH_KEY` lo restaurado no sirve. Si la copia es anterior a un cambio de `APP_ENCRYPTION_KEY`, hace falta además la clave de entonces (paso 4). Vuelve a crear `/opt/mt-secrets/backup-passphrase` (con la contraseña que guardaste) y `/opt/mt-secrets/rclone.conf` ("Preparar", pasos 2 y 3), y construye la imagen de herramientas: `DC --profile tools build backup`. Sigue en el paso 2.
1. **Solo en el mismo servidor: para la web y la copia diaria.** Comenta la línea de la copia en `sudo crontab -e`: una copia de la base restaurada pasaría a ser "la más nueva" y sus listas estarían incompletas. Si la API todavía responde, saca las listas de la base viva (son las más completas). Guarda también las líneas de borrados del registro **ahora**: se pierden al recrear el contenedor. Después para:
   ```
   DC exec -T api pnpm --silent api:cli privacy:erasures-list > /tmp/erasures-live.json
   DC exec -T api pnpm --silent api:cli media:retirements-list > /tmp/retirements-live.json
   DC logs api | grep -E 'privacy\.(customer|account)\.erased' > /tmp/privacy-log.txt
   DC stop web api
   ```
2. **Trae la copia y las listas**, con el `rclone` de la imagen de copias (usa `/opt/mt-secrets/rclone.conf`; en el servidor no hace falta instalarlo). El paquete que vas a restaurar y, aparte, **las listas más nuevas anteriores al desastre**, aunque restaures un paquete más antiguo:
   ```
   RCLONE() { DC --profile tools run --rm -T --entrypoint rclone -v /tmp:/restore backup "$@"; }
   RCLONE lsf b2:example-bucket/marathon-trips
   RCLONE copyto b2:example-bucket/marathon-trips/<paquete>.tar.enc /restore/<paquete>.tar.enc
   RCLONE copyto b2:example-bucket/marathon-trips/<listas>.tar.enc /restore/<listas>.tar.enc
   ```
   Copia igual sus `.sha256`. Quedan en `/tmp` del servidor. Abre las listas (quedan en `/tmp/lists/erasures.json` y `/tmp/lists/media-retirements.json`):
   ```
   DC --profile tools run --rm --entrypoint bash -v /tmp:/restore backup /scripts/backup/open-lists.sh /restore/<listas>.tar.enc /restore/lists
   ```
   Lo borrado o retirado **después de la última copia** solo está en la base viva (paso 1) o, si no respondía pero el contenedor seguía ahí, en `/tmp/privacy-log.txt`. Con las líneas `privacy.customer.erased <id>` y `privacy.account.erased <id>` se monta un archivo `[{"customerId":"<id>","userId":null},{"customerId":null,"userId":"<id>"}]`; una línea de cliente no dice qué cuenta tenía.
3. **Restaura en una base nueva**, sin tocar la actual (compruébala antes como en "Probar la restauración"). Pega el bloque entero, **con los paréntesis**:
   ```
   (
     set -a; . deploy/production.env; set +a   # staging: deploy/staging.env
     DC --profile tools run --rm --entrypoint bash -e PGUSER=postgres -e PGPASSWORD="$POSTGRES_ADMIN_PASSWORD" -v /tmp:/restore backup /scripts/backup/restore.sh /restore/<paquete>.tar.enc --database marathon_trips_restored --files-dir /restore/files
   )
   ```
   Termina con `restore ok ... row counts match`, y la base anota a qué hora se restauró. Las extensiones de la base quedan del rol `mt_owner`; si sale `not owned by mt_owner`, una migración futura no podría actualizar esa extensión: habría que actualizarla a mano como `postgres`. Si la base destino es la viva, el script exige además `--replace --i-know-this-replaces-live-data`: úsalo solo con un paquete ya comprobado.
4. **Apaga las tareas en segundo plano** (apartado "Arrancar sin tareas en segundo plano"): escribe `JOBS_WORKERS=off` en `deploy/production.env`.
   **Si `APP_ENCRYPTION_KEY` cambió después de esa copia** (mira las fechas que apuntaste con cada clave), pon ahora en `APP_ENCRYPTION_KEY_PREVIOUS` la clave de la fecha de la copia y en `APP_ENCRYPTION_KEY_PREVIOUS_VERSION` su número. La actual y su número no se tocan.
5. **Cambia las bases, cierra sesiones y arranca solo la API.** La web sigue parada: nadie puede entrar todavía.
   ```
   DC exec db psql -U postgres -d postgres -c 'ALTER DATABASE marathon_trips RENAME TO marathon_trips_old' -c 'ALTER DATABASE marathon_trips_restored RENAME TO marathon_trips'
   DC exec db psql -U mt_owner -d marathon_trips -c 'UPDATE sessions SET "revokedAt" = now(), "revokeReason" = $$restore$$ WHERE "revokedAt" IS NULL' -c 'UPDATE login_tokens SET "consumedAt" = now() WHERE "consumedAt" IS NULL'
   DC build
   DC up --no-start api
   DC cp /tmp/files/. api:/data/files
   DC up -d api
   DC exec api printenv JOBS_WORKERS   # debe decir off
   DC exec api pnpm api:cli maintenance:on
   ```
   Si `printenv` no dice `off`, para la API (`DC stop api`) y corrige el archivo (paso 4) o la terminal antes de repetir.
   El `up -d api` ejecuta `migrate` con el código construido y la API no arranca si la base va atrasada: mira `DC logs migrate api` y, si falló, ve a "Si falla la migración". Todos vuelven a entrar. Un cliente que quitó su verificación en dos pasos después de la copia la tendrá otra vez: puede quitarla desde su página de seguridad o pedir `customer:2fa-reset`.
   **Si pusiste una clave anterior en el paso 4**, pasa ahora los secretos a la actual, con las tareas todavía apagadas y antes de abrir la web:
   ```
   DC exec api pnpm api:cli keys:status
   DC exec api pnpm api:cli keys:reencrypt
   ```
   La última línea debe decir `Nothing needs a previous key`. **Una copia hecha a mitad de un cambio de clave tiene secretos con dos claves antiguas**, y solo cabe una cada vez: `keys:status` dice `STOP` y nombra el número de versión que falta (`cannot be read with key version N`). Hazlo en dos vueltas: `keys:reencrypt` con la primera, cambia las dos líneas `_PREVIOUS` por la otra clave y su número, `DC up -d api`, y `keys:reencrypt` otra vez. No pases al paso 9 hasta que no quede ninguno, salvo las cuentas de pasarela de "La única excepción al `STOP`" ("Claves del servidor"). Después borra las dos líneas.
6. **Saca el informe** y guárdalo:
   ```
   DC cp /tmp/lists/erasures.json api:/tmp/erasures.json
   DC cp /tmp/lists/media-retirements.json api:/tmp/media-retirements.json
   DC exec -T api pnpm --silent api:cli restore:report --erasures /tmp/erasures.json --retirements /tmp/media-retirements.json | tee /tmp/restore-report.txt
   ```
   Dice a qué hora se restauró, qué borrados y retiradas faltan, qué harían las tareas en cuanto se enciendan, el correo en cola, y el personal, roles, claves de API, cuentas de pasarela, webhooks e interruptores de la base restaurada (nombres, nunca secretos). Se puede repetir cuantas veces haga falta: no cambia nada.
7. **Cierra los accesos que vuelven, antes de abrir la web.** Compara el informe con lo que sabes que cambió desde la copia y corrige en la base (`DC exec db psql -U mt_owner -d marathon_trips`). Ejecuta solo las líneas que hagan falta, con tus valores. Estos cambios no quedan en la auditoría: anótalos.
   <!-- restore-access-sql -->
   ```sql
   UPDATE users SET status = 'disabled' WHERE kind = 'staff' AND email = 'persona@example.test';
   UPDATE api_keys SET "revokedAt" = now(), "revokeReason" = 'owner_disabled' WHERE "ownerUserId" = (SELECT id FROM users WHERE kind = 'staff' AND email = 'persona@example.test') AND "revokedAt" IS NULL;
   DELETE FROM user_roles WHERE "userId" = (SELECT id FROM users WHERE kind = 'staff' AND email = 'persona@example.test') AND "roleId" = (SELECT id FROM roles WHERE key = 'nombre_del_rol');
   DELETE FROM role_permissions WHERE "roleId" = (SELECT id FROM roles WHERE key = 'nombre_del_rol') AND "permissionKey" = 'nombre.del.permiso';
   UPDATE api_keys SET "revokedAt" = now(), "revokeReason" = 'manual' WHERE prefix = 'prefijo_de_la_clave' AND "revokedAt" IS NULL;
   UPDATE provider_accounts SET status = 'paused', "pauseReasonCode" = 'staff' WHERE "displayName" = 'Nombre de la cuenta' AND status = 'active';
   UPDATE webhook_subscriptions SET enabled = false, "disabledReason" = 'manual' WHERE url LIKE 'https://receptor.example.test/%';
   ```
   Las líneas son, por orden: desactivar a una persona, revocar sus claves de API (si no, vuelven a valer al reactivarla), quitarle un rol, quitar un permiso a un rol, revocar una clave de API, pausar una cuenta de pasarela cuyas credenciales cambiaron (las nuevas se ponen en el paso 9) y desactivar un webhook. Si alguien había tenido que reiniciar su contraseña o su autenticador: `DC exec api pnpm api:cli staff:reset --email <correo>`. Si el motivo del desastre fue una intrusión, cambia además todas las claves y contraseñas.
8. **Repite los borrados y las retiradas** con las listas más nuevas, y también con las de la base viva o el registro si las tienes (`DC cp` y la misma orden; repetirlas no hace daño):
   ```
   DC exec api pnpm api:cli privacy:erasures-reapply /tmp/erasures.json
   DC exec api pnpm api:cli media:retirements-reapply /tmp/media-retirements.json
   DC exec api pnpm api:cli media:rebuild
   ```
   Cada línea dice qué pasó. `NOT erased`: en la copia tenía un viaje o un pago abierto, o algo impide borrarlo; cierra el viaje en el panel (paso 9) y bórralo desde la ficha. `unmatched`: en esta base no hay nada con ese identificador, así que no se confirma el borrado; es lo normal si la persona se registró después de la copia, pero compruébalo. En ambos casos la orden termina con error. Cada imagen se retira con su motivo original. Si `media:rebuild` termina con error, falta algún original en `filedata`: restaura antes los archivos y repítelo.
9. **Abre la web** (en mantenimiento, solo entra el personal). En un servidor nuevo, apunta antes el DNS (paso 3 de "Pasos"). Este `up` también ejecuta `migrate` con el código puesto (no cambies de versión a mitad de la restauración).
   ```
   DC up -d --build
   ```
   Repasa en el panel lo que quede: **Team** (`/admin/staff`), **Roles** (`/admin/roles`), **Connections** (`/admin/integrations`: borra los webhooks que habías borrado; si cambiaste un secreto, cámbialo otra vez), **Payment gateways** (`/admin/gateways`: vuelve a poner las credenciales nuevas y el estado de cada cuenta) y **Feature switches** (`/admin/flags`). Revoca los enlaces de pago que ya habías revocado. El panel avisa de que las tareas están paradas ("Background work is paused") y el monitor da el motivo `jobs_paused`.
10. **Concilia los pagos del hueco, antes de encender las tareas.** En **Payment checks** (`/admin/reconciliation`) pulsa "Run now" en cada cuenta de pasarela (pide permiso y código del autenticador; 5 veces por hora). Mira además el panel de cada pasarela desde la hora de la copia. La conciliación apunta sola las disputas y los reembolsos que la pasarela deshizo después de hacerlos (abre una tarea por cada uno); el resto solo lo señala y lo haces tú:
    - **Transferencias bancarias** del hueco: anótalas en la reserva ("Record a transfer") según el extracto del banco.
    - **Aprobaciones** del hueco: vuelve a aprobarlas en el panel. Si el plazo de la solicitud ya venció, el panel la rechaza y no se puede alargar: el cliente tiene que pedirla otra vez.
    - **Pagos con tarjeta** del hueco: si la copia ya conocía el intento de pago, no caduca mientras siga vivo y se sincroniza al encender las tareas. Para que la pasarela vuelva a avisar, reenvía sus eventos desde su panel; con el modo mantenimiento puesto se rechazan (503), así que quítalo unos minutos (`maintenance:off`, la web enseña datos antiguos mientras tanto) y ponlo otra vez. Los eventos se guardan y se procesan al encender las tareas.
    - **Pagos cuyo intento no existe en la copia** pueden no aplicarse solos (salen como pago desconocido): decide tú (devolverlo en la pasarela y pedir que paguen otra vez).
11. **Descarta el correo antiguo en cola**, con las tareas todavía apagadas (la orden se niega si no lo están). `<hora>` es la que da el informe como hora de restauración:
    ```
    DC exec api pnpm api:cli mail:discard-queued --before <hora>
    DC exec api pnpm api:cli mail:discard-queued --before <hora> --apply
    ```
    La primera solo cuenta y dice de cuándo es el correo más antiguo y el más nuevo. Con `--kind <clave>` (repetible) se limita a unos tipos. Nunca toca correo creado después de restaurar. Si avisa de que deja correos porque hay un envío en curso, repítela pasados 5 minutos. Con `--apply`, si deja alguno por ese motivo la orden termina con el código 3 (verás `Exit status 3`) y la línea `NOT all discarded`: no sigas hasta que termine sin ella. Los fallidos anteriores a la restauración quizá ya se enviaron después de la copia: `mail:retry-failed` los salta (`skipped_before_restore`) salvo con `--include-before-restore`, y "Send again" pide confirmarlo con ese aviso; comprueba antes de hacerlo. Los caducados no se pueden reenviar. La hora de la restauración la anota `restore.sh`; en una base restaurada de otra forma vale la última `--before` de una orden que descartó algo, y si no hubo ninguna no hay esta protección. Un recordatorio descartado no se vuelve a enviar; un enlace de entrada se puede pedir otra vez. En el panel salen como "Not sent (discarded after a restore)". Si la base no anota la hora (se restauró sin `restore.sh`), añade `--restored-at <hora>`, mira las fechas que enseña la primera orden y, si son las esperadas, añade `--i-have-checked-the-time` junto a `--apply`.
12. **Antes de encender las tareas, apaga las automatizaciones.** En **Feature switches** (`/admin/flags`) comprueba que `module.automations` está apagado (en un servidor real lo está salvo que lo hayas encendido: sin fila es apagado) y apágalo si no. La copia trae como concedido el consentimiento de quien se dio de baja en el hueco: una regla de marketing podría escribirle. Con el interruptor apagado los eventos se quedan retenidos. Déjalo así hasta que decidas qué hacer con las reglas de marketing; al encenderlo, los eventos retenidos de más de 48 horas se anotan como omitidos (`event_too_old`) y no se ejecutan.
    **Ese interruptor cubre solo las automatizaciones.** El otro correo de marketing es el aviso que se envía al poner un paquete en `open`: las suscripciones restauradas vuelven como confirmadas y ese aviso no tiene interruptor. Poner un paquete en `open` escribe a todos los suscritos a los avisos de esa carrera, incluido quien se dio de baja en el hueco: tenlo presente antes de reabrir paquetes y antes de encender las tareas.
13. **Enciende las tareas.** Borra `JOBS_WORKERS=off` (o pon `on`), `DC up -d` (ejecuta `migrate` con el código construido; la API no arranca si la base va atrasada), `DC exec api pnpm api:cli maintenance:off`. Lo que quede en cola se ejecuta entonces, y lo vencido caduca. Comprueba `GET /admin/system/status`, pon la línea de la copia en el cron (en un servidor nuevo, como en "Copia") y haz una copia a mano.
14. **Avisa a los clientes afectados**, a mano: quienes tengan que repetir una solicitud o un pago, y quienes recibieron algo que ya no consta. No hay envío en bloque para esto. Las bajas de correo del hueco se perdieron y no se pueden consultar. Anota lo ocurrido. **No borres los archivos de listas de `/tmp` mientras algún borrado salga como `NOT erased` o como `unmatched` sin comprobar**; cuando todos estén resueltos, borra esos archivos y `marathon_trips_old` (contiene datos que habías borrado).

#### Arrancar sin tareas en segundo plano (después de restaurar)

Una copia trae la base como estaba: correos en cola, eventos de las pasarelas sin procesar y plazos que entretanto han vencido. Con las tareas encendidas, la API los ejecuta en cuanto arranca: envía esos correos (algunos quizá ya salieron después de la copia), caduca solicitudes y avisa a sistemas externos.

- **Apagar:** añade `JOBS_WORKERS=off` a `deploy/production.env` (en staging, a `deploy/staging.env`) y arranca con `up -d` (que ejecuta `migrate` con el código puesto). Escríbelo en el archivo, no solo delante de la orden: el siguiente `up` las encendería. Una variable `JOBS_WORKERS` exportada en la terminal manda sobre el archivo.
- **Mientras está apagado:** la web y el panel responden, pero no se envía ningún correo (tampoco los enlaces de acceso), los eventos de las pasarelas se guardan sin procesar, no caduca nada, no sale ningún recordatorio y no corre ninguna programación. El modo mantenimiento, en cambio, no para las tareas.

**Imágenes de las carreras (tarea 15.2a).** El volumen `publicmedia` (lo que Caddy sirve en `/media`) no entra en la copia: son datos derivados que `media:rebuild` regenera desde los originales de `filedata`. Si tenías en el cron `media:retirements-list > /opt/mt-secrets/media-retirements.json`, ya puedes quitarlo: la lista viaja con cada copia.

- Una queja sobre una imagen sin acceso al panel: `DC exec api pnpm api:cli media:takedown --image <id> --reason "<motivo>"` (también para imágenes de carreras borradas). Después, haz una copia a mano.
- Si restauras una carrera borrada (no hay botón; solo a mano en la base), ejecuta `media:rebuild --race <id>` para volver a publicar sus imágenes.

## Monitor del sistema y modo mantenimiento (tarea 8.6)

- **Monitor:** `GET /admin/system/status` (permiso `platform.system.read`; el rol de propietario lo tiene). Devuelve el estado de la base, cada cola de tareas (esperando, activas, fallidas en 24 h, antigüedad de la más antigua), eventos pendientes y fallidos, correos en cola y fallidos, y la última copia (`ok`, `stale` si pasa de 26 h, `unknown` si no hay archivo). `status` es `ok` o `attention`, con `reasons` en códigos fijos (`queue_backlog:mail.send`, `mail_failed`, `backup_stale`...). Solo cuentas, edades y nombres de cola: nunca direcciones ni datos de trabajos. En el panel se ven los códigos en **Ajustes (`/admin/settings`), sección «System monitor»**; el detalle completo, con la sesión del panel abierta, en `https://<dominio>/api/admin/system/status`.
- **Vigilancia externa (tarea 24.6).** A un servicio de vigilancia se le da **`https://<dominio>/api/uptime`**: `200` si la web, la API y la base responden, `503` si la API o la base no. No uses `/api/health`: solo dice que el proceso web está en pie (es lo que Docker pregunta a ese contenedor). En modo mantenimiento `/api/uptime` sigue en `200`. `GET /health` de la API (interno) responde `503` si la base no contesta en 2 s.
- **Aviso por correo (tarea 24.6).** Cada hora, si el estado es `attention`, se envía a cada propietario activo un correo con los códigos y el enlace a `/admin/settings`, como máximo uno al día (día de Brisbane); si al ir a enviarse todo está bien, está apagado o falla el envío, ese día no se da por avisado. Se apaga en **Ajustes (`/admin/settings`), sección «System monitor», botón «Turn off the email»** (permiso `platform.setting.manage`; por defecto encendido). Sigue las reglas de correo: en producción solo llega con `MAIL_MODE=live`; en staging y desarrollo, solo a la lista permitida. Si la API o la base están caídas no puede enviar nada: para eso está la vigilancia externa.
- **Tareas diarias (tarea 24.6).** `dailyJobs` muestra cuándo terminó bien por última vez la limpieza de sesiones (`auth.maintenance`), la comprobación del libro (`payments.ledger`) y la conciliación (`payments.reconciliation`). Una ejecución perdida porque la API estaba parada se hace una vez al arrancar (desde el segundo arranque con esta versión).

| Código | Qué significa | Qué hacer |
|---|---|---|
| `maintenance_on` | El modo mantenimiento está encendido. | Apágalo cuando termines (`maintenance:off`). |
| `jobs_paused` | Las tareas en segundo plano están apagadas (`JOBS_WORKERS=off`): no sale correo ni caduca nada. | Enciéndelas cuando termines ("Arrancar sin tareas en segundo plano"). |
| `queue_backlog:<cola>` | Un trabajo espera hace más de 5 minutos. | `docker compose ... logs api`; comprueba `JOBS_WORKERS=on` y reinicia `api`. |
| `queue_failed:<cola>` | Trabajos fallidos en las últimas 24 h. | Busca el código del error en los registros de `api`. |
| `job_overdue:<cola>` | Una tarea diaria no ha terminado bien en 26 h. | Ver «Tarea diaria atrasada», debajo de la tabla. |
| `events_pending_old` | Eventos sin repartir hace más de 5 minutos. | Registros de `api`; reinícialo. |
| `event_deliveries_failed` | Un evento no se pudo entregar a su destino interno. | Registros de `api`; avisa a quien mantenga el código. |
| `mail_queued_old` | Correos en cola hace más de 10 minutos. | Comprueba el proveedor SMTP y la cola `mail.send`. |
| `mail_failed` | Correos fallidos en las últimas 24 h, incluidos los que caducaron sin poder salir. | Sección "Correo (SMTP)": credenciales, remitente, proveedor. Después, "Después de una caída del proveedor de correo". |
| `webhook_deliveries_failed` | Webhooks salientes fallidos en 24 h. | Panel de integraciones: revisa el destino. |
| `webhooks_auto_disabled` | Un webhook saliente se desactivó tras 50 fallos. | Arregla el destino y reactívalo en el panel. |
| `alert_no_recipient` | El aviso está encendido y no hay propietario activo. | Crea o reactiva un propietario, o apaga el aviso (Ajustes, sección «System monitor»). |
| `secrets_unreadable` | Hay secretos guardados que la clave de cifrado no puede leer. | `keys:status` dice cuáles. "Si se pierde la clave de cifrado" y "La única excepción al `STOP`", en "Claves del servidor". |
| `secrets_on_previous_key` | Un cambio de la clave de cifrado está a medias. | `keys:reencrypt` ("Cambiar la clave de cifrado", paso 6). Se apaga en una hora como mucho, o al reiniciar `api`. |
| `backup_unknown` | (Producción) no hay registro de ninguna copia. | Haz una copia y programa el `cron` (sección de copias). |
| `backup_stale` | La última copia buena tiene más de 26 h. | Ejecuta la copia a mano y mira su error. |
| `backup_not_offsite` | (Producción y staging) la última copia quedó solo en el servidor, o su registro no lo dice. | Configura `BACKUP_REMOTE_KIND` y el destino, y copia de nuevo. |
| `backup_not_encrypted` | (Producción y staging) la última copia no está cifrada, o su registro no lo dice. | Configura la frase de cifrado y copia de nuevo. |
| `client_ip_private` | (Producción) llegan peticiones sin la IP real del cliente. | Sección "IP real del cliente": `TRUST_PROXY` y `WEB_TRUSTED_PROXY_HOPS`. |

**Tarea diaria atrasada (`job_overdue:`).**

- **La API o las tareas estaban paradas a su hora** (servidor apagado, `JOBS_WORKERS=off`): enciéndelas; al arrancar `api` se hace la ejecución perdida, una vez.
- **La tarea se ejecutó y falló:** reiniciar **no** la repite. Vuelve a ejecutarse en su próxima hora programada (UTC: `auth.maintenance` 03:17, `payments.ledger` 17:40, `payments.reconciliation` 18:10). Mira el código del error con `docker compose ... exec db psql -U postgres -d marathon_trips -c "SELECT name, completed_on, output FROM pgboss.job WHERE state = 'failed' ORDER BY completed_on DESC LIMIT 10"` y los registros de `api`, y corrige la causa.
- **Conciliación:** puedes lanzarla a mano en el panel, **Money › Payment checks**, botón «Run now for …» (pide el código del autenticador). Sirve para revisar las cuentas ya, pero el código sigue hasta que la ejecución programada termine bien. La comprobación del libro y la limpieza no tienen ejecución manual.

- **Modo mantenimiento:** con el interruptor `platform.maintenance` encendido (panel de interruptores, auditado, o por línea de comandos), todo responde `503` con `Retry-After: 120`, salvo `GET /health`, el inicio de sesión del personal y la API del panel (`/admin/*`), para que el personal pueda ver el monitor y apagarlo. Las tareas en segundo plano siguen funcionando. Si nadie puede entrar al panel: `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml exec api pnpm api:cli maintenance:on` (también `maintenance:off` y `maintenance:status`). La web pública todavía no tiene una página propia de mantenimiento: los visitantes verán su pantalla de error genérica mientras dure; para un aviso bonito, la mejora es una página estática en Caddy.

## Código del autenticador en el panel (paso reforzado)

- **Personal que no es owner:** cada acción marcada con paso reforzado pide un código del autenticador de los últimos 5 minutos.
- **Owner:** si **entró con un código del autenticador**, ese código vale durante toda la sesión (12 h como máximo, 2 h sin actividad), salvo en las acciones críticas, que siempre piden un código de los últimos 5 minutos: gestionar personal y roles (`access.user.manage`, `access.role.manage`), crear o revocar claves de API (`integrations.apiKey.manage`), cuentas de pasarela y sus credenciales (`payments.providerAccount.manage`, `payments.providerAccount.manageCredentials`), los datos de cobro que ven los clientes en transferencia y PayID (`payments.method.manage`), el destino de un reembolso manual (`payments.refund.confirmManual`) y borrar los datos personales de un cliente (`privacy.customer.erase`). Cuenta solo cómo **entró** la sesión: si entró con un código de recuperación, no tiene la exención en toda su vida, aunque después confirme con un código del autenticador (ese código vale 5 minutos, como para los demás). Las sesiones abiertas antes de este cambio tampoco la tienen: hay que volver a entrar. Si pierde el rol de owner, en la petición siguiente se le pide código como a los demás. Decisión de Oscar del 2026-12-06 (tarea fix-owner-step-up).
- **Claves de API:** nunca pueden usar una acción con paso reforzado.
- **Auditoría:** toda acción autorizada por el código de entrada del owner en lugar de un código reciente lleva `_context.stepUp: session_mfa` en su entrada del registro, tanto si el paso reforzado lo pide la ruta como si lo comprueba el servicio por dentro (por ejemplo, cambiar un ajuste financiero, publicar un campo personalizado o una automatización que hace algo con paso reforzado). Sin esa marca, la acción se confirmó con un código de los últimos 5 minutos o no necesitaba paso reforzado.

## Cuando un cliente avisa de un error (tarea 24.1)

1. **Pídele la referencia.** Ante un fallo inesperado, la web enseña abajo "If you contact us about this problem, give us this reference:" y un código. Si no lo apuntó, pídele la hora y qué estaba haciendo. No le pidas contraseñas, códigos ni datos de tarjeta.
2. **Busca el fallo en el registro de la API** (en `staging`, con `deploy/staging.env` y añadiendo `-f deploy/docker-compose.staging.yml`):
   `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml logs --no-log-prefix api | grep <referencia>`
   Sin referencia: `... logs --no-log-prefix --since 2h api | grep 'unhandled error'`.
3. **Lee la línea.** `route` es la ruta que falló, `error` y `code` el tipo de fallo y `stack` los archivos y líneas (los de `apps/api/dist` son los compilados). No lleva nombres, correos ni nada que escribiera el cliente. Pásala entera a quien vaya a arreglarlo. Si la referencia no aparece, busca `traces withheld` a esa hora: de un mismo fallo se escriben como máximo 5 líneas por minuto (60 entre todos) y esa línea dice cuántas faltan y nombra hasta diez de los fallos.
4. **Si pone `"status":503`**, la base de datos no respondió a tiempo y al cliente se le dijo que no se pudo confirmar: **mira en el panel si se hizo** antes de repetirlo. Si salen muchas, el servidor va corto.
5. **La petición en Caddy**, con la misma referencia (hora, respuesta y duración). En la dirección, `[removed]` ocupa el lugar de la consulta y de cada tramo que no sea una palabra de la ruta:
   `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml exec caddy grep <referencia> /data/logs/access.log`
   Lo anterior está en la misma carpeta, comprimido (`zcat /data/logs/access-*.gz | grep <referencia>`).

**Los fallos del propio Caddy** (la web no responde, una conexión se corta) están en `... logs caddy`, con la ruta, el estado y el punto del código de Caddy (`err_trace`), pero **sin el texto del error**: puede llevar la IP completa del visitante y Caddy no deja filtrarlo. Si el estado es 502 o 504, mira si `web` está `healthy` y su registro.

Los fallos de las tareas en segundo plano salen con `grep 'job failed'` (cola, trabajo e intento). Una orden de consola (`api:cli`) que falla escribe en su misma pantalla una línea `command failed` con `command`, `error`, `code` y `stack`; no queda en el registro del contenedor, así que cópiala de ahí. Cada contenedor guarda como máximo 100 MB de registro; al recrearlo (`up -d` tras un cambio) se empieza de cero.

**Cuánto dura el registro de acceso.** Al llegar a 20 MB, el archivo se aparta; se guardan diez. Los apartados de más de 30 días se borran, pero **solo cuando se aparta otro o al arrancar Caddy**, y el archivo en uso no caduca: con poco tráfico puede haber líneas de hace meses. Para borrar todo lo que hay (Caddy crea otro al arrancar; la web se corta unos segundos):

`docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml exec caddy sh -c 'rm -f /data/logs/access*' && docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml restart caddy`

**Antes de aplicar un cambio en el Caddyfile, valídalo** (CI ya lo hace en cada PR con `scripts/check-caddy.sh`; con un archivo que no entiende, Caddy no arranca y la web queda fuera). Desde la raíz del repositorio; en `staging`, con `Caddyfile.staging`:

`docker run --rm -e SITE_ADDRESS=example.com -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile`

## Si alguien del personal no puede entrar (tarea 22.4)

- **Alguien de fuera no puede bloquear una cuenta.** Los fallos de contraseña hacen esperar solo a la dirección que falla (una IPv4 o un /64 de IPv6), nunca a la cuenta. Esto depende de que la API vea la IP real: si todo el sitio llega con la misma (sección "Obligatorio: IP real del cliente"), los fallos de otro vuelven a hacer esperar a todos.
- **"Demasiados intentos".** Ha fallado varias veces alguien con tu misma IP pública: tú, tu oficina, tu wifi o, con datos móviles, otro cliente de tu operador. **Es el único bloqueo que otra persona todavía puede provocar:** le bastan unas cuatro contraseñas malas por hora desde esa misma IP. Entra desde otra conexión (del wifi a los datos del móvil, o al revés) o espera 15 minutos. `staff:reset` (abajo) también pone los contadores a cero, pero si quien falla sigue ahí volverá a pasar en esa conexión.
- **El código no vale aunque esté bien.** Si una cuenta recibe muchos fallos en un día, el panel deja de avisar de que la contraseña es mala y solo dice que el código no es correcto. Pulsa "Start again and check your password" y vuelve a escribir las dos cosas.
- **Salida que no depende de que el ataque pare:** `docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml exec api pnpm api:cli staff:reset --email <correo>`. Imprime un enlace de alta de un solo uso (24 horas). Cierra sus sesiones, borra su contraseña, su autenticador y todos sus intentos contados; la persona elige contraseña nueva y entra. También lo hace otro owner desde Team → "Reset sign-in". Úsalo además si sospechas que alguien sabe la contraseña.
- **Ver si hay un ataque:** en el registro de auditoría de esa persona. Durante un ataque verás:
  - Hasta 60 `auth.staff.signInFailed` al día: intentos a los que se respondió "contraseña mala".
  - Después, `auth.staff.signInUnconfirmed`: intentos a los que ya no se dice si la contraseña era buena. **Solo se escriben 20 por cuenta y hora**, así que contar esas filas no dice el tamaño del ataque.
  - El tamaño está en **`auth.staff.signInAttemptsSummarised`**: una fila por cuenta y hora, escrita unos minutos después de que acabe la hora, con los intentos que no tienen fila propia (`attempts`), desde cuántos orígenes distintos (`sources`, una IPv4 o un /64 de IPv6) y qué hora era (`hour`, en UTC: suma 10 para Brisbane). No guarda ninguna dirección. Si no hay fila, no se dejó nada sin escribir.
  - Los intentos contra correos que no son de nadie del personal salen igual, pero sobre "nadie" (`00000000-0000-0000-0000-000000000000`).
- **La señal que importa: `auth.staff.secondFactorFailed` sobre una persona.** Quiere decir que alguien escribió bien su contraseña y falló el código. Puede ser ella misma, que se equivocó; si no lo es, **alguien sabe su contraseña**: haz `staff:reset`. Tiene sitio propio (10 filas por cuenta y hora además de las 20 de antes), así que una avalancha de contraseñas malas no la tapa. Las que salen sobre "nadie" son de quien ni siquiera acertó la contraseña.

## Integraciones: claves de API y webhooks salientes (tarea 8.4)

- **Apagadas por defecto.** En producción no funcionan hasta que enciendes el flag `module.integrations` en el panel (Flags). Apagarlo es el interruptor de emergencia: ninguna clave autentica, no sale ningún webhook y los envíos pendientes se cancelan. Al volver a encenderlo, las claves que no se revocaron vuelven a funcionar.
- **Claves de API.** Se crean en `/admin/integrations` con un código de autenticador reciente. El token (`mtk_…`) se enseña una sola vez; guárdalo en el gestor de la otra herramienta. Una clave solo puede tener permisos de la lista de "usables por clave", que tú tengas en ese momento, nunca uno que pida código de autenticador, y caduca en 365 días como mucho. Se usa con la cabecera `Authorization: Bearer mtk_…` contra `https://<tu dominio>/api/...`. Desactivar o reiniciar a una persona revoca todas sus claves, y reactivarla no las revive.
- **Webhooks.** Solo `https`, en el puerto 443, a direcciones públicas. El secreto (`whsec_…`) se enseña una vez al crear o rotar; tras rotar, el anterior sigue firmando 24 horas. Cada envío lleva las cabeceras `webhook-id`, `webhook-timestamp` y `webhook-signature` del estándar [Standard Webhooks](https://www.standardwebhooks.com). El receptor debe verificar la firma, rechazar marcas de tiempo de más de 5 minutos y descartar duplicados por `webhook-id`: un mismo aviso puede llegar dos veces. **No hay orden garantizado**; para un mismo registro, ordena por `data.aggregateVersion`.
- **Reintentos.** Hasta 7 intentos en unas 21 horas. Tras 50 fallos seguidos, el webhook se desactiva solo y el monitor lo avisa (`webhooks_auto_disabled`).
- `WEBHOOK_DEV_ALLOWLIST` solo vale fuera de producción: en producción se ignora y la API lo avisa al arrancar.

## Documentación de la API (tarea 18.1)

- **Pública, en `/docs/api`.** Muestra el catálogo y el contenido publicados y las operaciones que puede llamar una clave de API. Depende del flag `docs.public_api` (panel → Flags): al arrancar, la API lo crea **encendido en staging** (y en desarrollo y pruebas) y **apagado en producción** si no existe; nunca cambia el valor que pongas tú. Apagado, el documento responde 404 al momento, la página pasa a 404 y el enlace "API" del pie desaparece en como mucho un minuto.
- **Completa, en el panel (`/admin/api-docs`).** Todas las operaciones con su acceso. Solo para quien tenga el permiso del monitor del sistema (`platform.system.read`); no depende del flag.
- **"Try it out".** En la pública solo hace lecturas y no envía las cookies del navegador. En la completa, solo lecturas fuera de producción y nada en producción.
- Para apagarla del todo: flag `docs.public_api` apagado. Para quitar la vista del panel a alguien: quitarle `platform.system.read`.

## Actualizaciones

Las migraciones (los cambios de la base) las aplica el servicio `migrate`, que se ejecuta una vez y termina. La API no migra: al arrancar comprueba que la base está al día y, si no, se para con una línea que empieza por `Refusing to start` (`docker compose ... logs api`).

En las órdenes de abajo, `dc` es una abreviatura que se define una vez en cada terminal, desde `/opt/marathon-trips`:

```bash
dc() { docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml "$@"; }
# En staging:
# dc() { docker compose --env-file deploy/staging.env -f deploy/docker-compose.prod.yml -f deploy/docker-compose.staging.yml "$@"; }
```

**Actualizar, paso a paso:**

1. **Copia de seguridad:** `dc --profile tools run --rm backup`. No sigas si no termina en `backup: ok` (en staging sin copias configuradas, sáltalo solo si puedes perder los datos).
2. **Anota la versión actual:** `git describe --tags --always`. Es a la que volverías.
3. **Trae la nueva:** `git fetch && git checkout <nueva etiqueta>`.
4. **Construye:** `dc build`. Nada cambia todavía en la web. No lo saltes: sin construir, `migrate` ejecutaría las migraciones de la versión anterior.
5. **Comprueba la configuración**, todavía con la web en marcha: `dc run --rm --no-deps api pnpm api:cli config:check`. Lee las variables como las leerá la API nueva, sin conectar con nada. Bien: `Configuration ok` y `echo $?` dice `0`. Mal: una línea que empieza por `Refusing to start` o `Invalid configuration` y dice qué revisar (por ejemplo, `SITE_ADDRESS` es solo el nombre, sin `https://`, y `WEB_ORIGIN` es `https://` + ese nombre). **No sigas**: corrige `deploy/production.env` (en staging, `deploy/staging.env`), si cambiaste `WEB_ORIGIN` repite `dc build`, y repite la comprobación. Si `SITE_ADDRESS` tiene hoy dos nombres, deja solo uno: Caddy solo atiende los que estén ahí, así que desde el siguiente `up` el otro deja de servirse; redirígelo antes desde fuera de este servidor o asume que dejará de responder.
   Comprueba también que las claves del archivo leen lo que hay guardado: `dc run --rm --no-deps api pnpm api:cli keys:status`. No arranca la aplicación ni escribe nada, así que se puede ejecutar antes de migrar. La última línea debe decir `Nothing needs a previous key` (o `still needed`, si estás a mitad de un cambio de clave). **Si dice `STOP`, no sigas**, con dos excepciones: las cuentas de pasarela de "La única excepción al `STOP`" ("Claves del servidor"), y `STOP: this database is behind this version`, que aquí es normal si la versión nueva guarda algún secreto en un sitio nuevo (la base aún no está migrada; todo lo que hay se lee). En ese segundo caso sigue, y repite la orden en el paso 9, antes de arrancar. La primera vez que actualices a una versión con esta orden: hasta ahora `APP_ENCRYPTION_KEY_VERSION` no llegaba a la API; si tu archivo tiene esa línea con un número distinto de 1, ponle 1.
6. **Ensaya en una copia restaurada** (apartado "Ensayar antes"). Necesita la copia del paso 1: sin copia no hay ensayo.
7. **Para la web:** `dc exec api pnpm api:cli maintenance:on` y después `dc stop web api`.
8. **Segunda copia, con la web ya parada:** `dc --profile tools run --rm backup` (solo necesita la base). **No sigas si no termina en `backup: ok`.** Anota el nombre del paquete que escribe esa línea (`mt-backup-...tar.enc`): es la copia a la que volverías, porque la del paso 1 no tiene las reservas ni los pagos escritos desde entonces. No te fíes de "la última": la copia diaria puede ejecutarse después de un fallo.
   - **Si la copia falla**, no ejecutes `up` (migraría sin esta copia). Arregla la copia y repítela, o vuelve a la versión anterior ("Volver a la versión anterior", caso "No se aplicó ninguna migración").
   - **En staging sin copias configuradas** esta orden siempre termina con error. Como en el paso 1, puedes seguir sin copia **solo si puedes perder los datos**; si no puedes, configura antes las copias y no sigas. Sin copia tampoco hay ensayo (paso 6), y si la migración falla la salida puede ser empezar de cero (`dc down -v`, que **destruye los datos**; después ejecuta otra vez `scripts/deploy/bootstrap.sh`, como en "Arranque rápido"). En producción no hay excepción.
9. **Migra:** `dc run --rm migrate` y lee el resultado. `echo $?` justo después debe decir `0`, y el texto debe acabar indicando que las migraciones se han aplicado o que no había ninguna pendiente. Si no, ve a "Si falla la migración" y **no sigas**.
   Si en el paso 5 `keys:status` dijo `STOP: this database is behind this version`, repítelo ahora, antes de arrancar: `dc run --rm --no-deps api pnpm api:cli keys:status`. **Si todavía dice `STOP`, no arranques**, salvo por las cuentas de pasarela de "La única excepción al `STOP`".
10. **Arranca:** `dc up -d`. Vuelve a ejecutar `migrate` (no hace nada) y después arranca la API y la web.
11. **Comprueba:** `dc ps` con todo `healthy`, `dc logs --tail 50 api` sin `Refusing to start`, y entra en `/admin`. Luego `dc exec api pnpm api:cli maintenance:off`. Si la API no queda `healthy` y el registro no dice `Refusing to start`, no sigas ni quites el mantenimiento: ve a "Volver a la versión anterior".

Si alguien ejecuta `dc up -d --build` sin seguir estos pasos: se construye, `migrate` aplica lo pendiente (sin copia previa) y arranca la API; si la migración falla, la API nueva no arranca y lo más probable es que la web también quede caída, porque Compose suele quitar antes los contenedores anteriores (no probado aquí). Tras reiniciar el servidor, Docker arranca los contenedores sin mirar el orden: la API puede reiniciarse varias veces con esa misma línea en el registro hasta que la base responde; si la línea dice que la base va atrasada o que hay una migración sin resolver, no se arregla sola.

### Ensayar antes en una copia restaurada

Hazlo siempre antes del paso 7: una migración puede fallar con los datos reales aunque en pruebas vaya bien. `verify-restore.sh` restaura una copia en una base desechable, pero la borra al terminar; para el ensayo usa `restore.sh`, que la deja. Con el código nuevo ya construido (paso 4):

Pega el bloque entero, **con los paréntesis**: lo que se carga o se exporta dentro desaparece al cerrarlos. Sin ellos, las variables de `production.env` quedarían en la terminal, y en Compose lo que hay en la terminal manda sobre `--env-file`: un cambio posterior en el archivo (por ejemplo `JOBS_WORKERS=off` tras restaurar) no tendría efecto en esa terminal.

```bash
(
  set -a; . deploy/production.env; set +a   # staging: deploy/staging.env
  dc run --rm --no-deps api pnpm api:cli config:check &&   # paso 5
  # El paquete de la copia del paso 1, traído a /tmp como en "Probar la restauración".
  dc --profile tools run --rm --entrypoint bash -e PGUSER=postgres -e PGPASSWORD="$POSTGRES_ADMIN_PASSWORD" -v /tmp:/restore \
    backup /scripts/backup/restore.sh /restore/<paquete>.tar.enc --database marathon_trips_rehearsal --files-dir /tmp/rehearsal-files &&
  export MIGRATION_DATABASE_URL="postgresql://mt_owner:${MT_OWNER_PASSWORD}@db:5432/marathon_trips_rehearsal" &&
  # Solo migra si la orden va a ir a la base del ensayo.
  [ "$(dc run --rm -T -e MIGRATION_DATABASE_URL migrate node -e 'console.log(new URL(process.env.MIGRATION_DATABASE_URL).pathname)')" = /marathon_trips_rehearsal ] &&
  dc run --rm -e MIGRATION_DATABASE_URL migrate
  echo "ensayo: $?"
)
```

La última línea debe decir `ensayo: 0`. Si dice otra cosa, la web sigue como estaba: no actualices, vuelve a la versión anterior (`git checkout <la anotada> && dc build`) y guarda el error. Al terminar, borra la copia, que tiene datos de clientes: `dc exec db psql -U postgres -c "DROP DATABASE marathon_trips_rehearsal WITH (FORCE)"`.

### Actualizaciones de seguridad (tarea 24.8)

CI falla si una dependencia de producción tiene un aviso alto o crítico sin excepción vigente (`scripts/audit-exceptions.json`). Dependabot solo abre PR de seguridad, y **nada se fusiona solo: los revisas y fusionas tú (Oscar)**; para que funcione, activa una vez «Dependabot alerts» y «Dependabot security updates» en los ajustes del repositorio. Las acciones de GitHub (fijadas por commit) y las imágenes base (fijadas por digest) no esperes que se actualicen solas: hay que renovar esas referencias a mano de vez en cuando y, al desplegar, reconstruir con `dc build`.

## Si falla la migración

Qué pasa: `migrate` termina con error y Prisma deja esa migración marcada como fallida. Mientras siga así **no aplica ninguna**, y la API nueva no arranca (`Refusing to start: migration <nombre> failed...`). Repetir la orden o reiniciar no lo arregla. Las migraciones anteriores a la fallida de esa misma actualización **sí quedan aplicadas**.

**1. Lee el fallo.** El texto de `dc run --rm migrate` (o `dc logs migrate`, si fue un `up`) y el registro de Prisma:

```bash
dc exec db psql -U postgres -d marathon_trips -x -c "SELECT migration_name, started_at, logs FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL"
```

**Si no sale ninguna fila**, la migración no llegó a empezar (lo habitual: no pudo conectar, o la contraseña de `mt_owner` no es la de `deploy/production.env`; en staging, `deploy/staging.env`). Lee el error de la orden, arregla la causa y repite `dc run --rm migrate`; **no uses `resolve`**. Cuando termine bien, sigue con los pasos 10 y 11.

La columna `logs` guarda el error. Puede citar datos de la base: no la pegues en ningún sitio público. Si se cortó a medias (se apagó el servidor, se cerró la orden), `logs` puede estar vacía.

**2. Asegúrate de que ya no está corriendo.** Una orden larga puede seguir en la base aunque el contenedor ya no exista. Esto no debe devolver filas (espera, y no hagas la copia diaria a la vez):

```bash
dc exec db psql -U postgres -c "SELECT pid, state, left(query, 80) FROM pg_stat_activity WHERE usename = 'mt_owner'"
```

**3. Mira qué ha quedado.** Cada migración es un archivo, `apps/api/prisma/migrations/<nombre>/migration.sql`, sin transacciones propias dentro: PostgreSQL trata un archivo enviado de una vez como una sola transacción, así que lo esperable es que no haya quedado nada. No lo des por hecho: busca en la base dos o tres de las cosas que crea o cambia el archivo (una del principio y una del final), por ejemplo con `dc exec db psql -U postgres -d marathon_trips -c '\d "<tabla>"'`.

**4. Márcala según lo que veas:**

| Lo que hay en la base | Orden | Qué significa |
|---|---|---|
| **Nada** de la migración (lo normal tras un error) | `dc run --rm migrate pnpm exec prisma migrate resolve --rolled-back <nombre>` | "No se aplicó": se volverá a intentar |
| **Todo** (se cortó después de aplicarse, antes de anotarlo) | `dc run --rm migrate pnpm exec prisma migrate resolve --applied <nombre>` | "Ya está": no se repetirá |
| **Una parte** | Ninguna | No marques nada: restaura el paquete anotado en el paso 8 ("Restaurar de verdad"), o pide ayuda |

`--applied` sobre una migración que no está entera deja la base rota sin aviso: ante la duda, no lo uses.

**5. Sigue por uno de estos caminos:**

- **La causa está arreglada** (faltaba espacio en disco, se cortó, o hay una versión corregida): si hay versión nueva, `git checkout` y `dc build`; después `dc run --rm migrate` y los pasos 10 y 11. Con el mismo código y los mismos datos, un error de datos volverá a fallar.
- **No hay arreglo todavía:** vuelve a la versión anterior (abajo).

### Volver a la versión anterior

**Primero resuelve la migración fallida** (puntos 2 a 4), todavía con el código nuevo. La versión anterior se topa con el mismo bloqueo, también las que migraban al arrancar la API.

**Si has cambiado `APP_ENCRYPTION_KEY` alguna vez, no vuelvas sin más a una versión anterior a la tarea 24.5.** Esas versiones creen que la clave del archivo es siempre la número 1: no leerían nada de lo guardado y lo nuevo quedaría mal etiquetado. Antes, todavía con el código nuevo, deshaz el cambio ("Cambiar la clave de cifrado", "Deshacerlo") hasta la clave número 1, con `keys:status` diciendo `Nothing needs a previous key` y sin líneas `_PREVIOUS`. Si la número 1 se cambió porque se filtró, no vuelvas a esas versiones. Para saber si es anterior: `git cat-file -e <versión anterior>:docs/done/24.5.md` da error.

Después mira qué se llegó a aplicar en esta actualización:

```bash
dc exec db psql -U postgres -d marathon_trips -c "SELECT migration_name, finished_at FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at DESC LIMIT 10"
git ls-tree --name-only <versión anterior> apps/api/prisma/migrations/
```

- **No se aplicó ninguna migración que la versión anterior no tenga:** es seguro. `git checkout <versión anterior> && dc build && dc up -d`, comprueba y quita el modo mantenimiento.
- **Se aplicó alguna:** las migraciones no se deshacen solas. **No es seguro** si la migración quita o renombra una tabla o columna, añade una columna obligatoria sin valor por defecto, endurece una restricción o un disparador, o añade un tipo de valor que ya se haya guardado: el código viejo no puede funcionar así. Solo si la migración únicamente **añade** cosas opcionales puede el código viejo seguir (la API avisa con `The database is ahead of this version` y arranca). Si no lo tienes claro, trátalo como no seguro: restaura el paquete anotado en el paso 8 ("Restaurar de verdad", con el código anterior ya construido; se pierde lo escrito desde esa copia, y como se hizo en modo mantenimiento, apágalo al terminar) o espera a una versión corregida.

- **Sistema:** `sudo apt full-upgrade` cada mes y reinicio si lo pide el kernel.
- **Migración 0069 (tarea 24.9):** la API conserva solo los permisos que usa en las tablas que no son datos de la aplicación. Se aplica sola con las demás; no hay nada que hacer.

### Imágenes construidas antes de la tarea 21.1: reconstruir y borrar

Hasta la tarea 21.1, `deploy/staging.env` y `deploy/production.env` (contraseñas de la base y claves de la aplicación) se copiaban **dentro de las imágenes `api` y `web`**. Si construiste alguna antes, actualizar el código no basta: la imagen vieja y la caché de construcción siguen guardando el archivo. Después de actualizar, desde la raíz del repositorio (en `staging`, `deploy/staging.env` y añade `-f deploy/docker-compose.staging.yml`):

```bash
docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml build --no-cache api web migrate
docker compose --env-file deploy/production.env -f deploy/docker-compose.prod.yml up -d
docker image prune -f           # borra las imágenes viejas, ya sin etiqueta
docker builder prune --all -f   # borra la caché de construcción
docker image ls                 # si queda alguna imagen vieja de marathon-trips (otro nombre o etiqueta): docker image rm <id>
```

Comprueba que no quedan archivos (solo deben salir los `.example`): `docker compose ... exec web sh -c 'ls -A /app /app/deploy'`, y lo mismo con `api`. En un ordenador donde hayas usado el `docker-compose.yml` de desarrollo con esos archivos presentes, `docker compose down --rmi local` y las dos órdenes `prune`.

**Si una imagen vieja se subió a un registro o se copió a otra máquina (`push`, `save`), da los secretos por filtrados:** bórrala allí y cámbialos. Si nunca salió del servidor, cambiarlos es opcional.

- **Staging sin datos que conservar** (lo más simple): `docker compose ... down -v` (**destruye los datos**), borra `deploy/staging.env` y ejecuta otra vez `scripts/deploy/bootstrap.sh`, que genera todo nuevo.
- **Contraseñas de la base** (`POSTGRES_ADMIN_PASSWORD`, `MT_OWNER_PASSWORD`, `MT_APP_PASSWORD`): cambiar solo el `.env` no cambia la base. Ejecuta `docker compose ... exec db psql -U postgres`, usa `\password postgres`, `\password mt_owner` y `\password mt_app` (usa valores sin `/` ni `+`, como en el paso 5), escribe los mismos en el `.env` y `up -d`.
- **Las claves de la aplicación** (`FILE_SIGNING_KEY`, `APP_ENCRYPTION_KEY`, `AUTH_HMAC_KEY`, `EMAIL_HASH_KEY`): cada una tiene su fila en "Claves del servidor", con qué deja de funcionar y qué hacer. La de cifrado se cambia sin perder nada con "Cambiar la clave de cifrado".

## Lo que sigue sin hacer (queda para Oscar y para otras tareas)

- Crear cuenta, servidor y dominio; el correo real y su dominio; el modo real de las pasarelas (no existe todavía y requiere sandbox verificado).
- Revisión de seguridad completa y comprobación del proxy real: tarea 8.5.
- Cortafuegos de aplicación: no existe; la tarea 8.5 revisa si hace falta.
- Pantalla del monitor en el panel y página pública de mantenimiento: pendientes (ver `docs/done/8.6.md`).
