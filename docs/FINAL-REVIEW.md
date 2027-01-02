# Revisión final de Oscar

Todo lo que en modo autónomo se decidió, se dejó sin verificar o necesita tus ojos. Lo actualiza el hilo de cierre de cada fase. Nada de esta lista detuvo el trabajo, pero **nada se abre al público ni cobra dinero real hasta haberla repasado.**

## Prioridad al cerrar la fase 24 (2026-12-31)

Fase 24 = operaciones: actualizar, restaurar, claves, registros, correo y CI (#213 a #227). La guía es `docs/deploy/guide.md`; el detalle, `docs/done/24.*.md` y `docs/reviews/24.*.md`. Migraciones nuevas: `0063`, `0065`, `0067` y `0069`.

### Qué hacer

1. **22.2 fusionada el 2027-01-02 tras la cuarta ronda («aprobar»)** (#197). Qué significa para ti:
   - la próxima actualización del servidor aplica también la migración `0070`;
   - el personal tiene ahora una salida para el dinero retenido (aceptarlo o devolverlo), los pagos que no cuadran, las credenciales que la pasarela rechaza y los avisos de la pasarela atascados ("Procesar otra vez"). Los dos permisos nuevos (`payments.payment.resolveMismatch` y `payments.webhookEvent.process`) solo los tiene el propietario hasta que los repartas;
   - lee el aviso al cliente de que estamos comprobando su pago y los textos nuevos del panel (`docs/done/22.2.md`);
   - quedan desbloqueadas, sin hacer, y esperan que des el visto bueno y el orden: 23.2 (ejemplos de firma fijos para las pasarelas y pruebas de disputas, reembolsos y conciliación contra el Stripe falso), 23.8 (avisar al personal cuando una pasarela deshace un reembolso que había salido bien), 23.9 (corregir una transferencia apuntada en la reserva equivocada), 24.16 (cambiar todas las credenciales de una cuenta de pasarela cuando las guardadas no se pueden leer) y el cambio de la clave `AUTH_HMAC_KEY` en lo que afecta a las direcciones de aviso de las pasarelas (la 24.5 solo lo diseñó).
2. **GitHub, en los ajustes del repositorio:** enciende «Dependabot alerts» y «Dependabot security updates» (hoy apagados). Sin eso `.github/dependabot.yml` no hace nada y no te enteras de fallos conocidos en las librerías. Las imágenes base (fijadas por digest) y las acciones de GitHub (fijadas por commit) se renuevan a mano de vez en cuando; no está confirmado que Dependabot renueve los digest.
3. **Antes del próximo despliegue, lee "Actualizaciones" en la guía**, que está reescrita: las migraciones las aplica ahora un servicio aparte (`migrate`), y `config:check` y `keys:status` se ejecutan **antes** de parar la web. Nadie lo ha ensayado en un servidor: ensáyalo en staging primero. La actualización aplica las cuatro migraciones de arriba y la `0070` de la 22.2, y descarga exactamente las imágenes de PostgreSQL y Caddy fijadas.
4. **Claves** (guía, "Claves del servidor"), porque sin ellas se pierden datos:
   - guarda fuera del servidor `production.env`, el archivo de la contraseña de las copias y `rclone.conf`, y compara su `sha256sum` en los dos lados;
   - apunta cada clave de cifrado con su número y sus fechas;
   - si tu archivo tiene `APP_ENCRYPTION_KEY_VERSION` con un número distinto de 1, ponle 1;
   - ensaya un cambio de clave en staging.
   Si se pierde la clave de cifrado, hoy no se pueden volver a escribir las credenciales en la misma cuenta de pasarela (24.16, desbloqueada y sin empezar).
5. **Cosas nuevas que mirar cuando esté desplegado:** da `https://<dominio>/api/uptime` a un servicio de vigilancia externo (así sabes que la web ha caído); el correo diario del monitor a los propietarios (se apaga en `/admin/settings`, sección «System monitor»); la lista del personal con los correos fallidos y el botón "Send again"; las líneas de error del registro, con su referencia (cómo leerlas: guía, "Cuando un cliente avisa de un error"); y el registro de acceso de Caddy.
6. **Si alguna vez restauras una copia, sigue los pasos nuevos al pie de la letra** (tareas apagadas, informe, descartar el correo en cola, automatizaciones apagadas y solo después encender las tareas), y no pongas un paquete en `open` sin leer el aviso del paso 12. Si se pierde el disco, se pierden los borrados de datos y las bajas de correo posteriores a la última copia: las listas guardadas junto a cada copia lo reducen, no lo eliminan.
7. **Pagos con tarjeta con verificación del banco:** la vuelta acaba ahora siempre en una página nuestra. No se ha comprobado contra una pasarela real (el adaptador que lo usa es `experimental`) ni en un navegador a través de Docker y Caddy.
8. **Lee las dos frases nuevas en español** de la página de vuelta del pago (`apps/web/messages/es-ES.json`).
9. **Sin probar fuera de CI:** Docker, Compose y Caddy (los hilos no los tienen). Todo lo que la guía escribe con `docker compose` se ha comprobado con scripts y con la prueba de humo de CI, no a mano en un servidor.

### Elecciones que esperan tu confirmación

- La 24.13 (correo) se fusionó después de una tercera ronda de revisión que terminó en "cambios necesarios" con un cambio exacto, y que según el revisor bastaba aplicar sin otra revisión; el coordinador lo comparó byte a byte.
- En la 24.5 se amplió una línea de una prueba que protege los pagos (un tercer archivo puede nombrar las columnas de credenciales), compensada con guardas nuevas; el revisor independiente lo juzgó aceptable.
- Si un servidor de correo rechaza por su política con el código 5.7.1, se reintenta unas 12 horas y el motivo habla de nuestra cuenta: es el precio de no culpar nunca al destinatario de una caída nuestra.
- Cuando una orden de consola falla por un error de una librería, en pantalla solo sale la clase y el código del error y la remisión al registro.
- Tras restaurar, `mail:discard-queued` deja el correo con un envío en curso y termina con el código 3; el reenvío en bloque salta los fallidos anteriores a la restauración salvo que se pida, y "Send again" pide confirmación.
- Dos avisos de seguridad de librerías quedan exceptuados hasta el 2027-02-26 (`effect` y `mysql2`: solo llegan con la herramienta de línea de órdenes de Prisma; la API no los usa y no hay MySQL).
- Un servidor con `SITE_ADDRESS` o `WEB_ORIGIN` escritos de forma rara se niega a arrancar con una línea; `config:check` lo enseña antes de parar la web.

### Seguimientos anotados, sin hacer

- Órdenes de consola contra una base en uso durante una actualización.
- Alta de la verificación en dos pasos del personal.
- Páginas de error sin formato.
- Tiempos de espera de la web.
- Clasificación de rechazos de correo.
- Comprobador de la configuración de despliegue y filtro del registro de Caddy.
- Avisos de pagos (la 22.2 ya está; sin empezar).
- Contracargos en otra moneda sobre dinero ya devuelto.
- Endurecer una guarda de la migración de pagos.
- Una prueba del portal del cliente sensible a la medianoche.
- Listas permitidas de las pruebas y los detalles menores anotados al cerrar la fase 23.

## Prioridad al cerrar la fase 23 (2026-12-31)

Fase 23 = hacer que las pruebas signifiquen algo (#205 a #211). No hay migraciones nuevas. Detalle en `docs/done/23.*.md` y `docs/reviews/`.

### Qué hacer

1. **La 22.2 ya está fusionada** (2027-01-02). Las tres tareas que frenaba, 23.2 (pruebas de las pasarelas), 23.8 y 23.9, esperan ahora tu visto bueno y el orden.
2. **Pagos, pendiente:** la revisión de tareas antiguas dejó pendiente trabajo en dos áreas, los avisos al personal sobre reembolsos (23.8) y la corrección de una transferencia ya registrada (23.9). Todavía no hay ningún pago real.
3. **Confirma un comportamiento:** la víspera de la salida, en la última hora antes de medianoche (con el intento de pago en 60 minutos, que es lo normal), un cliente puede pedir la reserva pero no pagarla al momento. La solicitud caduca a medianoche si el personal no la aprueba, aunque el texto que ve dice que se revisará.
4. **En staging (solo tú tienes acceso):**
   - queda una comprobación pendiente sobre los registros del servidor web;
   - enciende el acceso de clientes siguiendo los pasos nuevos de "Primer arranque" (`docs/deploy/guide.md`): configura el correo, enciéndelo, pide un enlace a tu propia dirección y apágalo si no llega.
5. **Despliegue:** los archivos de producción y de staging pasan ahora `JOBS_WORKERS` (tareas en segundo plano, encendidas por defecto).

### Elecciones que esperan tu confirmación

- El único interruptor "necesario para un sitio en marcha" es el acceso de clientes.
- Si un formulario se envía antes de que la página termine de cargar, se muestra una página que lo explica. En la vuelta del pago dice que mires la reserva antes de pagar otra vez.

### Sin explicar y límites

- Una ejecución de CI se colgó cinco minutos en la prueba de navegador de la configuración de transferencias y no dejó informe; no se repitió en 29 ejecuciones locales.
- Un error 500 en las pruebas de proveedores con carga y un fallo de la prueba del buscador global vistos en local tampoco se han reproducido.
- Las ejecuciones con fecha simulada cubrieron 85 de los 242 archivos de pruebas de la API y ninguna prueba de navegador.
- Nada se ha probado contra Stripe real ni con Docker en marcha.

### Seguimientos anotados, sin hacer

- Lote de operaciones: la respuesta cuando una operación fuera de reservas agota el tiempo.
- Detalles menores de la revisión de tareas antiguas.
- Detalles menores del aviso de interruptores y de su guía (23.7) y del aviso de formularios (23.10).
- Cobertura de las pruebas de topes de peticiones (23.6) y de la guarda de fechas (23.3).

## Prioridad al cerrar la fase 22 (2026-12-30)

Fase 22 = segunda tanda de arreglos (#195, #196 y #198 a #203). La 22.2 (#197) se fusionó después, el 2027-01-02. Detalle en `docs/done/22.*.md` y `docs/reviews/22.*.md`.

### Qué hacer

1. **Actualiza el servidor.** `main` añade las migraciones `0055`, `0057`, `0058`, `0059`, `0060` y, de la 22.2, la `0070` (era la `0056`; ese número no se usa). Si todavía no habías pasado de la `0054`, ejecuta antes la consulta de comprobación de `docs/done/21.4.md`.
2. **Revisa las páginas legales.** Al aplicar la `0057`, cualquier página normal que estuviera en una dirección legal pasa a ser legal, muestra "pendiente de revisión legal" y abre una tarea por cada una. Si es `terms`, quien tenga el pago abierto tendrá que volver a aceptar las condiciones una vez.
3. **Corrige los textos con palabras de acreditación.** Lee la tarea que se abre al primer arranque, o ejecuta `pnpm api:cli claims:report` dentro del contenedor de la API, y corrige lo que liste.
4. **Privacidad:** si ya creaste una página de privacidad a partir del borrador, edita a mano la sección 7.2 en el panel (conserva la frase antigua de baja en un clic). La marca de revisión legal pendiente se mantiene.
5. **Roles:** quien tenga `content.content.manage` sin `content.content.publish` ahora propone cambios en lugar de editar lo publicado.
6. **Si alguien del personal no puede entrar** por demasiados intentos, usa `staff:reset` (está en `docs/deploy/guide.md`, "Si alguien del personal no puede entrar").
7. **Sigue pendiente de la fase 21:** reconstruir las imágenes de staging, contratar un proveedor SMTP y encender el acceso de clientes.
8. **Sin probar:** nada se ha probado contra Stripe real ni con Docker en marcha.

### La decisión que bloqueaba la 22.2

Resuelta: el 2027-01-02 autorizaste una cuarta ronda de revisión, limitada al contracargo sobre dinero retenido que ya se había devuelto. Terminó en «aprobar» y la PR #197 está fusionada.

### Elecciones que esperan tu confirmación

- Una reserva pagada del todo se mueve con su paquete si el personal lo confirma, y hay que volver a enviarle el bono. El ajuste `paidInFullBlocksPackageMove` recupera el bloqueo.
- Todo traslado que deja peor a un cliente (más pérdida al cancelar, salida antes, menos noches, otras noches o un pago antes) pide confirmación con la lista. Mover las mismas noches a otros días cuenta.
- Adelantar la entrada pide confirmación aunque la estancia crezca.
- El nombre neutro solo se usa en las páginas de venta; una reserva conserva el nombre que se mostró al venderla.
- Una página general con una palabra rechazada se sirve sin esos párrafos. Los textos legales nunca se rechazan ni se cambian, solo se listan.
- Una plantilla de documento activa con una palabra rechazada se sustituye por la de fábrica en el PDF; los correos activos se envían tal cual.
- `/terms`, `/privacy`, `/complaints`, `/cancellation` y `/cancellation-policy` solo pueden ser páginas legales.
- Límites aceptados en la entrada del personal: alguien con la misma IP pública todavía puede retrasar a una persona del equipo, y una avalancha grande la hace esperar, sin errores.

### Seguimientos anotados, sin hacer

Anotados al revisar la 22.2:

- "Dismiss" debería volver a preguntar a la pasarela.
- El Stripe falso rechaza un reembolso tras una disputa perdida en parte y el simulador lo permite.
- Una clave que puede leer pero no cobrar pierde una venta en cada nueva comprobación automática.
- El tope de los plazos tiene una copia en `payments/core/` (`movedPlanItems`) que conviene unificar con `pricing/payment-deadlines.ts`.
- Un cambio de reserva que añade noches antes del viaje no adelanta el saldo ya planificado (`amendedPlanItems`): el plan y el correo pueden decir una fecha posterior a la salida, aunque la página de la reserva diga la correcta.

Del resto:

- El panel muestra a quien publica solo el nombre de la imagen de un borrador, no la imagen ni su texto alternativo.
- Cada edición de una imagen en una página legal ya pendiente escribe otra entrada de auditoría.
- Habitaciones, extras y cupos de la exportación de datos llevan la referencia y las etiquetas, pero no qué habitación ni cuántas personas.
- `amendment.service.ts` lee los viajeros sin un orden fijo. *(Fase 23: resuelto en 23.4.)*
- La vista previa de un cambio de reserva todavía devuelve una fecha de saldo sin tope (la web no la muestra).

### Pruebas intermitentes

- `finance-reports.test.ts > forecast_brisbane_dates`, si se reutiliza una base. *(Fase 23: resuelto en 23.4.)*
- `paypal.unit.test.ts` (límite de 5 s) y `suppliers.test.ts` (un 500), solo en la batería completa con carga. *(Fase 23: PayPal resuelto en 23.4; el 500 de proveedores no se reprodujo.)*
- `global-search.test.tsx` (límite de 5 s con carga; no reproducido). *(Fase 23: sigue sin reproducirse.)*
- `amendments/flow.test.ts > a_change_of_many_places` (orden de los viajeros). *(Fase 23: resuelto en 23.4.)*
- Arregladas en 22.9: `race-form-geo.spec.ts` y la lentitud de `mutations.registry.test.ts`.

## Prioridad al cerrar la fase 21 (2026-12-30)

Fase 21 = seis arreglos (#188 a #193). Detalle en `docs/done/21.*.md` y `docs/reviews/21.*.md`.

### Qué hacer

1. **Staging:** reconstruye las imágenes y borra las antiguas (`docs/deploy/guide.md`, "Imágenes construidas antes de la tarea 21.1"). Cualquier imagen construida cuando existía `deploy/*.env` lo lleva dentro. Si alguna imagen antigua se subió a un registro o se copió a otra máquina, cambia los secretos.
2. **Antes de desplegar la migración 0054** (es decir, antes de actualizar el servidor), ejecuta la consulta de comprobación de `docs/done/21.4.md`.
3. **Correo:** contrata un proveedor SMTP antes de abrir producción y rellena las variables nuevas (`SMTP_USER`, `SMTP_PASSWORD`, `SMTP_TLS`, además del servidor y `MAIL_FROM`). En staging, lee el correo en el buzón interno por túnel SSH (guía, "Leer el correo de staging"); no se ha probado aquí porque no hay Docker. Staging solo envía a `@example.test` y `@example.com`.
4. **En un servidor nuevo,** enciende en `/admin/flags` el acceso de clientes (`auth.customer_sign_in`) y los módulos que quieras.
5. **Stripe:** nada se ha probado contra Stripe real (no hay claves de prueba).

### Elecciones que esperan tu confirmación

- Una edición cancelada no admite ningún pago (ni enlaces ni recordatorios); una terminada admite el saldo si el depósito ya estaba pagado.
- Cuando el negocio cancela una edición, el cliente no puede cancelar por su cuenta; el personal elige entre "cancelada por nosotros" (devolución completa) y la política de penalización. **Decide** si quieres devolver todo automáticamente o reserva a reserva (el borrador de condiciones distingue si cancelamos nosotros o el organizador).
- No se avisa automáticamente a los clientes de que una edición se ha cancelado: la tarea del personal dice que hay que contactarles.
- `/about`, `/contact`, `/faq`, `/legal/*` y `/docs/api` no se pueden redirigir; `/races/<slug>` y `/pages/<slug>` sí. Crear, cambiar, apagar o borrar una redirección a un sitio externo pide step-up.
- No se añadió el listado de disputas al adaptador de Stripe: una disputa cuyo webhook de apertura se pierda sigue sin descubrirse en el barrido.

Ya decidido por ti (2026-12-30) y **sin construir**: cambiar las fechas de un paquete con reservas vivas se rechazará, y mover las reservas exigirá una acción explícita que deje registro.

### Seguimientos anotados, sin hacer

- La exportación de datos personales lee habitaciones y extras sin marcar cuáles retiró un cambio.
- En el listado de conciliación de disputas nuevas, una lectura fallida de la pasarela detiene el listado entero; y una disputa registrada por webhook mientras el barrido la resuelve puede abrir una tarea de más. Solo ocurre con un adaptador que liste actividad (el simulador).
- La huella del presupuesto de cancelación guarda un sí o no de "cancelada", no la hora de la cancelación.
- `finance-reports.test.ts > forecast_brisbane_dates` puede fallar si se reutiliza una base.
- Los paneles de cobros pendientes y de previsión de caja siguen contando el saldo de las reservas de una edición cancelada hasta que se cancelan.

## Prioridad al cerrar la fase 20 (2026-12-24)

Fase 20 = el cliente paga con tarjeta sin salir de la web (Stripe) y el panel dice si los clientes pueden pagar. Tareas 20.1 a 20.4, 20.fix-1 y 20.fix-2 (#181 a #186), plan #179. Detalle en `docs/done/20.*.md`. **Nada de esto se ha probado contra Stripe real:** solo contra un Stripe falso y el simulador.

Sigue los pasos en orden. Usa solo claves de **prueba**, nunca reales, y no las pegues en un chat ni en un archivo del repositorio.

### a. Actualizar staging

1. En el servidor, entra en la carpeta del repositorio y ejecuta `git checkout main` y `git pull`.
2. Ejecuta el comando de arranque de siempre: `bash scripts/deploy/bootstrap.sh --domain <tu-dominio> --env staging`. Desde la tarea 24.3 la API ya no migra: las aplica el servicio `migrate`, que el arranque ejecuta antes de la API (ahora, todas las de `main`).
3. Comprueba que la web abre, que entras en `/admin` y que los servicios salen `healthy` (`docs/deploy/guide.md`).

### b. Conectar Stripe de prueba

Antes necesitas en staging un paquete abierto a la venta y las condiciones (`terms`) publicadas.

1. En Stripe, en modo de prueba, copia la clave secreta (`sk_test_…`) y la **publicable** (`pk_test_…`).
2. En el panel, abre Money › Payment gateways y el asistente para conectar Stripe. Añade la cuenta con las dos claves. Con la publicable, la cuenta nueva nace cobrando dentro de la web.
3. Copia la dirección de avisos que muestra el panel (solo se ve una vez). En Stripe, crea un webhook con esa dirección y marca **todos** los eventos de "Technical details", disputas incluidas.
4. Copia el secreto que da Stripe para ese webhook (`whsec_…`), pégalo en "Set notification password" y guarda.
5. Pulsa "Test connection" y después "Activate in test mode".
6. Pulsa "Offer … to customers". Sin este paso los clientes no la ven.
7. Haz el pago de prueba: en la web, con un cliente de prueba, pide un viaje, apruébalo en el panel si hace falta y paga con la tarjeta `4242 4242 4242 4242`, cualquier fecha futura y cualquier código.
8. Vuelve al asistente: el paso "Test payment received" debe salir hecho. Si no, revisa en Stripe que el webhook se entregó.

Si ya tenías una cuenta de Stripe en staging sin clave publicable, añádela con "Change credentials". Los pasos de aviso y de pago de prueba vuelven a "waiting". Después pulsa "Let customers pay inside this site" en la lista de pasarelas.

### c. Probar el pago dentro de la web

Abre antes la consola del navegador (F12) y anota cualquier error que hable de "Content Security Policy" o de algo bloqueado. Usa una reserva de prueba nueva para cada caso, o continúa la misma desde checkout.

1. **Tarjeta normal** (`4242 4242 4242 4242`). Debe verse el formulario de Stripe dentro de nuestra página, con el importe encima. Al pagar, la página de vuelta debe terminar en "Payment received".
2. **Verificación del banco** (`4000 0000 0000 3220`). Stripe debe pedir el paso extra; al superarlo, igual que el anterior. Repítelo recargando la página a mitad: nunca deben salir dos cobros en Stripe.
3. **Tarjeta rechazada** (`4000 0000 0000 0002`). El formulario debe decir que se ha rechazado y dejar probar otra.
4. **Formulario bloqueado:** bloquea `js.stripe.com` con las herramientas del navegador y recarga. En unos 15 segundos como máximo debe salir "The payment form could not load" con las otras formas de pagar (la página de Stripe y, si la tienes, la transferencia).
5. **Dos pestañas** con el mismo pago: en el panel de Stripe no deben quedar dos cobros.

Los tres números de tarjeta son de la página de pruebas de Stripe (https://docs.stripe.com/testing, copia del 2026-12-23).

### d. Móvil y lector de pantalla

Repite el caso 1 y el 4 en un móvil y con un lector de pantalla (VoiceOver o TalkBack). El título debe leerse al entrar, los avisos deben anunciarse y el formulario debe tener nombre. Solo hay pruebas automáticas.

### e. Decidir sobre las cuentas que ya existen

Ninguna cambia sola. Para que una cobre dentro de la web necesita la clave publicable y el botón "Let customers pay inside this site". El mismo sitio lo vuelve a apagar. Recomendación: encenderlo solo después de los pasos c y d. Apple Pay y Google Pay siguen en la página de Stripe hasta que verifiques el dominio (`docs/BLOCKED.md`).

### f. Texto de privacidad

El borrador de `privacy` (apartado 8.1) dice que solo usamos las cookies necesarias y ninguna de analítica ni publicidad. El script de Stripe puede poner cookies en nuestro dominio (se cree que `__stripe_mid` y `__stripe_sid`, sin verificar) y envía señales contra el fraude a Stripe. Mira en staging qué cookies aparecen (herramientas del navegador › Application › Cookies) y ajusta el texto antes de publicarlo. No se desactivaron las señales porque sube el riesgo de fraude.

### Límites conocidos

- **Pago nunca confirmado.** Con PayPal y Airwallex no se cierra solo, y bloquea otros pagos de esa reserva; el aviso dice qué mirar. Tampoco se cierra si hay referencia de la pasarela y esta ya no encuentra el pago.
- La revisión diaria de esos pagos mira 7 días atrás, con las claves actuales: si son de otra cuenta, no encontraría nada. Con más de 1000 por cuenta en ese plazo, algunos pueden no leerse. El texto de un aviso ya abierto no cambia aunque cambie el pago.
- Un cliente puede iniciar 10 pagos por hora; el siguiente se rechaza y se le da el contacto.
- Si la política de seguridad bloquea un marco interior de Stripe, la página no lo detecta. Las otras formas de pagar siguen a la vista.
- La clave publicable solo se comprueba por su forma: que sea de la misma cuenta se ve con el primer pago de prueba.
- La lista de pasarelas no avisa de que cambiar las claves reinicia las comprobaciones (el asistente sí).
- Control del libro: si sale un aviso "could not report" o "more … than it can list", hay diferencias sin aviso propio.
- Sin JavaScript no se puede pagar; la página lo dice y da el contacto.

## Prioridad al cerrar la fase 19 (2026-12-19)

Fase 19 = panel de administración para una sola persona, tras la auditoría de `docs/research/admin-audit/` (A, B, C) y su medición repetida (`D-after.md`). Tareas 19.1 a 19.9 y 19.fix-1 a 19.fix-10 (#157–#177), plan #156. Detalle en `docs/done/19.*.md`.

1. **Redesplegar staging desde `main`** (ahora hasta la 0053, ver la fase 20) con las migraciones de la fase 19, hasta la 0052 (`0052_search_unaccent`: extensión `unaccent` y función `mt_fold`; `prisma migrate deploy` la aplica). Después, recorrer "New trip" de cero, registrar una transferencia en una reserva y buscar un nombre sin tilde.
2. **Los dos fallos graves de D-after, arreglados (2026-12-19):** el precio de acompañante (19.fix-9, #177: el 0 solo se rellena y se guarda en la primera entrada de precios; en los demás casos la casilla queda vacía, nombrada como falta y con el botón "Use A$0.00 (free for supporters)"; los precios que faltan se nombran en la rejilla, en los diálogos y en la lista de salida) y la distancia (19.fix-10, #176: el formulario sigue al tipo de carrera). **Revisa a mano:** una distancia ya guardada con la longitud equivocada (p. ej. una media maratón a 42,195 km) no se corrige sola. 19.fix-9 revierte la regla de 16.3 y 19.6 ("solo se guarda si se confirma") solo para esa primera entrada (`docs/decisions.md`).
3. **Decide:** (a) si aprobar una solicitud debe seguir pidiendo confirmación (hoy sí, porque envía un correo al cliente); (b) si los datos bancarios se cifran en reposo (hoy se muestran enmascarados y se guardan sin cifrar, como antes de la fase); (c) si quieres reintentar o descartar correos fallidos (hoy se listan 14 días en Today y nada los quita).
4. **Valores por defecto elegidos sin ti** (`docs/decisions.md`, 2026-12-19): menú de 7 grupos y etiquetas renombradas (se mantiene "Supporter"); extra nuevo por persona y para todos; "Other" para 1–2 personas; asistente con fecha provisional, sin depósito sugerido, 1–4 viajeros, sin noches extra, y "Go live" que no publica las condiciones ni activa pagos.
5. **Límites conocidos:** una noche extra guardada a 0 se pinta "0.00" aunque la API la cuenta como falta (la misma trampa en otra fila; propuesta: pintar vacía la noche que la API cuenta como falta; tarea aparte); un borrador sin ningún precio de habitación ni de viajero y con nada en vigor vuelve a ofrecer el 0 del acompañante justo tras guardar (se ve y se nombra, y ese borrador no se puede publicar de todos modos); el componente antiguo de 16.3 (`PricesStep`/`InlinePrices`) ya no se pinta y queda sin usar; dos pestañas pueden crear dos cupos con la misma etiqueta; sin índice trigram para la búsqueda (hacerlo si crece el volumen); la portada mira los cambios de precio de los 20 paquetes más recientes; tablas con columnas generadas (previsión por meses, tarifas por ocupación) siguen anchas; la lista de salida a la venta lee como máximo 20 paquetes por edición.
6. **Lo que la medición encontró y queda (D-after)** (los textos de las pasarelas y los de "can book" se arreglaron en 20.2): la guía sigue en otra pantalla y su selector muestra direcciones web; dos versiones de precio con el mismo nombre el mismo día; página del paquete de 6.605 px y "Discounts, extra charges and promo codes" con 52 campos; el hotel de otra ciudad preseleccionado; el viajero principal sin nombre en la reserva y solo el recibo como documento.
7. **Sin verificar:** lector de pantalla y móvil a mano; las e2e de la fase solo se vieron pasar en CI. El puerto 4190 no sirve para la API en local (lista de puertos prohibidos de `fetch`).

## Prioridad al cerrar la fase 13 (2026-12-04)

Fase 13 = asistente de conexión de pasarelas en el panel: 13.1a API (#117) y 13.1b web (#118), con plan y código revisados por Opus (dos rondas cada uno) y verificador Haiku; 13.1c bloqueada. Detalle en `docs/done/13.1a.md`, `docs/done/13.1b.md` y `docs/plans/13.1-gateway-connect-wizard.md`.

1. **El asistente no permite cobrar dinero real:** solo cuentas de prueba; no hay control ni ruta al modo real. Cobrar de verdad exige una tarea futura de modo real, un adaptador `verified` (con `test:sandbox`) y tu aprobación expresa con step-up.
2. **Hueco abierto antes de cobrar:** nada comprueba que el endpoint de Stripe o PayPal esté suscrito a los eventos de disputa (ver BLOCKED); sin eso un contracargo podría no llegar.
3. Crear la cuenta en cada proveedor, aceptar sus términos y la verificación de identidad los haces tú en su web; el asistente da los pasos y enlaces oficiales ya documentados.
4. **Proceso:** el script e2e `apps/api/scripts/e2e-simulator-event.ts` descifra el secreto de webhook de una cuenta de simulador (solo `test` y `ci`, solo simulador): revisado por Opus.

## Prioridad al cerrar la fase 12 (2026-12-03)

Fase 12 = tres encargos de Oscar (2026-12-02) y un arreglo: 12.1 (#107), 12.2 (#109, migración 0045), 12.3 (#106), 12.4 (#108), 12.5 (#111), 12.6 (#112), 12.7 (#113) y 12.8 (#115), fusionadas en `main`; detalle en `docs/done/12.*.md`, `docs/done/12.close.md` y las decisiones en `docs/decisions.md`. Por importancia:

1. **Textos legales (12.3):** leerlos enteros, confirmarlos con su padre (contable) o un abogado, resolver **todos** los `[TO CONFIRM]` que quedan (ninguno: 12.8 resolvió los tres últimos el 2026-12-04, tras confirmar Oscar los textos con su padre; solo saldría el de contacto si faltase el correo o el teléfono) y publicar `terms` (sin ella no se cobra). Orden: `pnpm api:cli content:legal-drafts`. Puntos que confirmar: exclusiones y «sin reembolso» frente a la Australian Consumer Law; reembolso «solo con seguro y lesión» (lo devuelve Tabiso Run, decidido el 2026-12-03); el plazo adicional de 5 días tras el recordatorio de pago (`terms` 6.3) y la frase de compartición acotada de `privacy` 5.7 (12.7); política de cancelación de cada paquete (6.4) igual al texto (sin política, `no_policy` lo devuelve todo); Privacy Act o adhesión (s 6EA) y vía del OAIC; licencia AFS por seguros; decisiones automatizadas desde el 10-12-2026; obligaciones de agente de viajes por estado; GST; ¿agente de verdad con precio único?; la dirección 403/7 Hope St ya está en el historial git público; cada edición de `terms` obliga a aceptar de nuevo. Huecos de producto: no hay dato de seguro, ni marca de menor ni autorización de adulto por viajero. El revisor Opus no sustituye a un abogado.
2. **Proveedores de servicio (12.6, decidido el 2026-12-04):** la privacidad los describe por categoría, sin nombres ni países, y la lista actual se da a quien la pida; ya no hay que nombrarlos. Sigue pendiente elegir los reales (correo, alojamiento, pasarelas, copias) por la guía de despliegue, y tener a mano su lista y países para esas peticiones. Comparativa con otros operadores (12.7): `terms` ahora dice que el contrato de cada servicio es con su proveedor, que quien reserva es mayor de 18 y responde por los demás viajeros, plazo de 5 días ante un pago atrasado, tarifa de cambio mostrada antes de confirmar y reglas de las inscripciones. Decidido: sin cancelación por tramos y sin cancelación gratuita de 24 horas.
3. **Interruptor de `es-ES` (12.1):** solo tras la revisión nativa; encender exige owner, step-up y motivo. Si la purga falla, el selector puede tardar hasta ~60 s más la primera visita (conflicto interno del criterio (f), aceptado). Solo CI valida la e2e `locale-switch.spec.ts`.
4. **Plantillas propias (12.2):** leer cada una antes de ponerla en uso; el envío de prueba llega solo a tu correo (fuera de `MAIL_MODE=live`, una dirección fuera de `MAIL_DEV_ALLOWLIST` se suprime). Riesgo residual: una dirección de personal ajena que no esté en ninguna tabla nuestra no se detecta. Límites: la prueba de que el aviso a personal no lleva datos del cliente solo cubre el disparador Booking. `prisma migrate deploy` de la 0045 y las e2e, solo CI.
5. **Bombas de tiempo de fechas fijas (12.4):** `travellers.test.ts` falló el 2026-12-03 porque la edición de prueba tiene `endDate` fija (2027-06-20) y se movía solo `startDate`. Latentes, no tocadas: la edición del fixture (`support/catalogue.ts`, 2027-06-20) y los años 2027 y 2028 de `catalogue/public.test.ts`, `alerts.test.ts` y `custom-fields-api.test.ts`; fallarían cuando «hoy» las pase si alguna regla compara con hoy. `apps/web` (e2e y fixtures) no usa fechas relativas que crucen el año fijo.
6. **Decisiones de Oscar registradas (2026-12-02):** los nueve puntos de `docs/decisions.md` (textos de 11.5 intactos, sin reembolso automático, 2FA opcional, `es-ES` por panel, solo owner, marca y repositorio «según Oscar» sin comprobar, contable su padre, GST bajo A$75.000 a confirmar, venta como agente con seguro opcional).
7. **Proceso:** 12.1, 12.2 y 12.3 con plan y código revisados por Opus (aprobar con cambios, aplicados); 12.0, 12.4, 12.5, 12.6 y 12.7 sin revisor ni verificador (texto de riesgo bajo o medio; CI corre la misma batería). Batería completa: ver `docs/done/12.close.md`.

Lo anterior sigue vigente en las secciones siguientes.

## Prioridad al cerrar la fase 11 (2026-11-30)

Fase 11 = endurecimiento de bajo riesgo (11.1 a 11.5), todas fusionadas en `main`; detalle en `docs/done/11.*.md` y `docs/done/11.close.md`. Por importancia:

1. **Leer las seis plantillas de correo (11.5)** en Plantillas antes de activar reglas con correo o recordatorios de saldo (`balanceReminderOffsetsDays` por defecto `[14, 3]`). Los tres avisos al cliente son genéricos a propósito; el personal los adapta a cada regla.
2. **«Cargar más» de la auditoría en la web: no se hizo** (11.3). `GET /admin/audit` ya pagina por cursor (`{ items, nextCursor }`, máximo 50), pero `apps/web` no tiene pantalla de auditoría; hace falta una tarea en una fase futura.
3. **es-ES:** sigue apagado; 11.1 deja `ENABLED_LOCALES` en build y contenedor web (por defecto `en-AU`). Para publicarlo: revisión nativa y `ENABLED_LOCALES=es-ES` en `deploy/production.env`, y `up -d --build`. Correos, recibos, PDF y panel quedan solo en inglés (decisión del 2026-11-30).
4. **Migración 0044 (`organiser_export_places`)** y el presupuesto de JavaScript del e2e (11.4): solo los valida CI (`prisma migrate deploy`, Playwright). Las filas de auditoría anteriores a 11.3 conservan su lista de plazas.
5. **Resuelto:** puntos 12, 13, 18 (índice), 21 (API), 25 (`customer-area`), 26 (compose), 27, 29, 30 y 32, y la carrera de `flow.test.ts` del punto 6 de la sección de la fase 9.
6. **Proceso:** 11.1, 11.2, 11.4 y 11.5 sin revisor (riesgo bajo o medio); 11.3 con una ronda de revisor («cambios necesarios», corregidos). Batería completa del cierre en `docs/done/11.close.md`; `test/ops/backup.test.ts` sigue pidiendo superusuario de PostgreSQL (hueco de entorno, 12 omitidas).

Lo anterior sigue vigente en las secciones siguientes.

## Prioridad al cerrar la fase 10 (2026-11-29)

Fase 10 = respuestas de Oscar del 2026-11-29 convertidas en tareas (10.1 a 10.5 y `10.fix-1`), todas fusionadas en `main` con CI en verde; detalle en `docs/done/10.*.md` y `docs/done/10.close.md`. Por importancia:

1. **Marca «Tabiso Run»:** comprobar disponibilidad del nombre y del dominio (ASIC, ABN Lookup, IP Australia, registro del dominio) antes de publicar nada (10.1).
2. **Reserva inmediata (10.4):** nada es inmediato en producción hasta que una pasarela sea `verified` y declare `instantConfirmation`; entonces se activa por paquete (owner con step-up). Decidir reembolso automático del cobro tardío y correo «confirmed». Leer el informe del revisor de 10.4 (plan y código, «aprobar con cambios», todo aplicado).
3. **2FA de cliente y sesiones (10.3):** aprobar el procedimiento de reinicio por consola (§7 del plan) y encender `auth.customer_two_factor` cuando quiera. S-13 queda parcial (el personal no cierra sesiones una a una). Probar con una aplicación de autenticación real (sin verificar).
4. **Casilla `serviceMessageAck` (10.2):** confirmar que era la casilla del panel y no una del formulario de reserva.
5. **es-ES (10.5):** revisión por hablante nativo (traducciones de Claude), `ENABLED_LOCALES=es-ES` para publicar y decidir si se traducen correos, recibos y PDF. Presupuesto de JavaScript (+14 kB comprimidos en el acceso de cliente) lo valida CI.
6. **Resuelto:** S-14 y S-13 (parcial), casilla de aviso de servicio, regla «cancelled», `instantBooking` sin dueño, `stackable` y precio de modificaciones confirmados, e2e `customer-area` intermitente (10.fix-1; causa `getByText('Ada')` contra «sbaDates»).
7. **Pruebas hechas deterministas por 10.4:** `reminders.test.ts`, `events.test.ts` y `api-keys.test.ts` dependían del estado compartido de la base; mismas aserciones.
8. **Proceso:** 10.2 y 10.5 sin revisor (riesgo medio); 10.4 y 10.3 con revisor Opus. e2e de 10.3 y 10.5 solo vistas en CI. `test/ops/backup.test.ts` pide superusuario de PostgreSQL (hueco de entorno).

Lo anterior (sandbox, contable, permisos owner, servidor, repositorio público) sigue vigente en la sección siguiente.

## Orden de importancia (cierre final, 2026-11-26)

Estado: fases 0 a 9 en `main`, incluida `9.fix-1` (#89). **Ninguna pasarela es `verified`**: eWAY, Airwallex, Stripe pay later (Afterpay, Klarna, Zip), Stripe, PayPal y Pin son `experimental` contra falsos, y todo lo de eWAY, Airwallex, Stripe BNPL, Afterpay, Klarna y Zip está SIN VERIFICAR contra documentación o sandbox real. Orden: lo que bloquea salir a producción primero.

### 1. Bloquea salir a producción

- [ ] **Cuentas y claves de sandbox** (sin ellas ningún adaptador pasa de `experimental`): Stripe, PayPal, Pin, eWAY (cuenta de partner), Airwallex (autoservicio) y Stripe pay later (segunda cuenta de Stripe, A9); luego `test:sandbox` de cada una y sus secretos de repositorio para la prueba semanal (tabla en `docs/adding-a-payment-adapter.md`; variables en `docs/BLOCKED.md`). Pago de prueba completo con Stripe en sandbox.
- [ ] **Peticiones por escrito a proveedores** antes de activar nada: Airwallex (viajes es actividad restringida); Stripe y Afterpay (Afterpay prohíbe "Pre-orders" y el MCC 5962; comisiones del 4,99 % al 11 % sin poder repercutirlas; reembolsos a 120 y 180 días); eWAY (viajes, SAQ, recibos); Pin; Stripe y PayPal (viajes prepagados, sole trader con ABN).
- [ ] **Preguntas al contable:** GST (principal o agente, caja o devengo, Div 99, tax invoices en otra moneda, ajustes), cuenta fiduciaria y normas estatales, y el cambio D7 de 6.2 en "dinero a apartar". `gstRegistered: true` da error hasta validarlo.
- [ ] **Permisos solo owner** por asignar en el panel de roles (lista completa en `docs/BLOCKED.md`; la fase 9 no añade permisos).
- [ ] **Decisiones de copy y producto:** sustituir las páginas legales provisionales y publicar `terms` (sin ella no se inicia ningún pago); ~~`copy.test.ts` y "cancelled"~~ (resuelto, 10.1); ~~avisos de servicio (`serviceMessageAck`)~~ (casilla hecha, 10.2; confirmar); ~~S-13, S-14~~ (hechos, 10.3; queda S-24); `ENABLED_LOCALES` para `es-ES` tras revisión nativa (10.5).
- [ ] **Servidor:** seguir `docs/deploy/guide.md` en un entorno de pruebas, S-04 (IP real tras Caddy), copia externa con `rclone`, AWS, dominio y SMTP; repetir `verify-restore.sh`.
- [ ] **Repositorio público:** revisar el historial por datos sensibles y decidir si vuelve a privado.
- [ ] Leer los informes del revisor de pagos, libro y precios; comprobar a mano tres casos del motor de precios; cumplir los 8 hallazgos vinculantes del plan 0.1 (`docs/BLOCKED.md`).

### 2. Leer antes de dinero real (fase 9)

1. **Criterio 4 de la fase 9 ("adaptadores existentes sin cambios") queda PARCIAL.** El comportamiento de Stripe tarjeta, PayPal, Pin y el simulador no cambia (sus pruebas y baterías pasan sin editarlas), pero el núcleo cambió en 13 archivos de `apps/api/src/modules/payments/` (+564 −48): 9.1 amplió el núcleo de sesiones de tarjeta (flujo `before_charge`, formas de referencia por flujo, `gatewayEvents`, migración 0041) y reescribió 4 aserciones de la batería compartida; 9.3 añadió `amountRange` al enrutado, un texto nuevo de pago desconocido y, sobre todo, una **tarea de personal ante fallo de reembolso (`payments:refund_failed:<id>`) que afecta a todas las pasarelas** (`refunds.service.ts`, `app-refunds.service.ts`). Leer esos diffs.
2. **Criterio de 9.4 (prueba semanal): cumplido solo tras `9.fix-1`.** Antes el flujo tenía YAML inválido (18 ejecuciones rojas desde #85). Ahora parsea, y el `workflow_dispatch` manual terminó en verde (run 45639435770: job `plan` correcto, `sandbox` omitido por 0 adaptadores `verified`). No ha probado nada real.
3. **eWAY no puede ser `verified` hoy** (`gatewayEvents: 'none'`; P5 no se cumple hasta 9.1-F2): reembolsar solo desde el panel. Su 3-D Secure muestra "no se pudo mostrar" hasta el sandbox.
4. **Stripe pay later:** sin ruta para registrar un reembolso por transferencia de un pago de pasarela (9.3-F7); capacidades de pago aplazado en `testConnection` sin hacer (9.3-F8); la idempotencia por ejecución de `cancelPayment` no está demostrada hasta el sandbox (A15).
5. **Proceso:** rondas de revisión por encima del tope de 3 por tu instrucción permanente (4.4, 4.6, 6.4, 9.1, 9.2, 9.3). **La fusión final de 9.3 se hizo sin segunda pasada del revisor Opus:** su última corrección (una condición en `refunds.service.ts`) la revisó el coordinador leyendo el diff. 9.4 y las tareas de cierre no llevan revisor (riesgo bajo).
6. **Observaciones de bajo riesgo:** `metadata: {}` en listas de reembolsos de Airwallex (`REFUND_GET_RETURNS_METADATA`); reembolsos hechos en el panel de Airwallex sin metadata quedan como tarea manual; ~~carrera conocida de `flow.test.ts` "drive against expiry"~~ (resuelta, 11.2); `backup.test.ts` pide superusuario.
7. **Seguimientos sin tarea dueña:** 9.1-F1 y F2; 9.2-F1 a F6; 9.3-F1 a F8 (detalle en `docs/BLOCKED.md`).

### 3. Antes de aceptar dinero real (lista completa)

- [ ] Sustituir las páginas legales provisionales; validar el GST con tu contable; confirmación por escrito de cada pasarela que se vaya a activar (puntos de arriba).
- [ ] Mirar los recorridos manuales, las decisiones tomadas sin ti y lo construido sin verificar, más abajo.


## Prioridad al cerrar la fase 6 (2026-11-20)

Lo nuevo de 6.2, 6.4 y 6.6 y lo que cambia lo anterior, por importancia. Sigue todo contra simuladores y falsos. Detalle en `docs/done/6.close.md` y en la sección "Fase 6" más abajo.

1. **Contable, fórmula de "dinero a reservar" (6.2, D7):** cambiada; con lo pagado a proveedores a 0 da lo mismo que 4.6, pero ya no garantiza "nunca guardar menos de lo retenido" y no es la opción más conservadora. Confirmar si el dinero de clientes puede pagar proveedores y devolver anticipos propios. Sin GST en el resultado por viaje (6.6).
2. **Resultado por viaje incompleto (6.6):** sin comisiones de pasarela ("fees not imported"); la comprobación "costs" compara `cost_items` consigo misma, no con el libro; saldo corriente de la previsión desde 0. Probar la exportación para el contable con step-up y abrir el CSV en su hoja.
3. **Permisos nuevos solo de owner que debes asignar:** `payments.report.tripResult`, `payments.report.cashForecast`, `payments.export.accountant` (6.6), `suppliers.payment.record|void` (6.2) y `pricing.cancellationPolicy.*` y `operator_cancelled` (6.4); la cancelación online del cliente viene apagada.
4. **Decisión: `copy.test.ts` y "cancelled"** (`apps/web/src/lib/copy.test.ts`, línea 33): la regex prohíbe "cancelled", que es la ortografía australiana; debería marcar "canceled". Los textos evitan la palabra y la prueba no se tocó (6.4).
5. **Catálogo de textos del panel (6.6):** se dividió en `en-AU.admin.json` y `lib/i18n-admin.ts` para no subir el límite de 200 000 bytes de JavaScript público; un test de importaciones vigila que `app/` (salvo `app/admin`) no lo importe. Queda como tarea, si procede, sacar `admin.*` del todo del JavaScript público.
6. **Seguimientos por registrar:** reembolso de cortesía (`courtesy_refund_lowers_total_without_reopening_balance`), registro de reembolsos externos, verificación por sandbox de cada pasarela cuando des cuentas.
7. **Proceso:** rondas de revisión por encima del tope de 3 por tu instrucción permanente (4.4, 4.6 y 6.4; 4.5 cinco, 8.5 cinco). 4.6 se fusionó sin tercera pasada del revisor; 6.2 sin revisor sobre el commit final (verificador, CI y los deltas exactos de las correcciones); 4.5 antes de que su verificador informase sobre `7f057c1` (después limpio).
8. **Hallazgos menores del revisor de 6.6 no corregidos:** ninguno bloqueante (aprobar en la ronda 1; los menores se corrigieron en su rama).

## Prioridad al cerrar la fase 4 (2026-11-20): dinero

Lo nuevo de 3.3, 3.4, 4.1 a 4.6, 6.2 y 6.4, por importancia. Todo funciona contra simuladores y falsos; nada cobra en real. Detalle en `docs/done/` y en la sección "Fase 4 y dinero" más abajo.

1. **Sin sandbox real, ningún adaptador es `verified`:** Stripe, PayPal y Pin son `experimental`; sus supuestos (PayPal A1 a A9, Pin A1 a A18) solo se probaron contra falsos. Hacer un pago de prueba completo con claves de cada una antes de nada (`docs/BLOCKED.md`).
2. **GST y contable:** sin GST en los recibos; `gstRegistered:true` da error. Preguntas y cuenta fiduciaria en `docs/BLOCKED.md`; las afirmaciones del ATO del plan 4.6 están sin verificar. Además `fundsAfterMinor` se ordena por `createdTxId`: corregirlo antes de cablear el GST (4.6).
3. **6.2 D7:** la fórmula de "dinero a apartar" ya no garantiza "nunca guardar menos de lo retenido"; no es la opción más conservadora. Confirmar con el contable (6.2).
4. **Permisos del dinero, hoy solo owner:** `manage` y `manageCredentials` (se pueden dar a cualquier rol), `payments.refund.*`, `payments.dispute.*`, `payments.routingRule.manage`, `reconciliation.run`, `report.clientMoney`, `suppliers.payment.*`, los de cancelación y `operator_cancelled`; la cancelación online del cliente está apagada.
5. **Retención para reclamaciones (GDPR art. 17(3)(e), APP 11.2)** en disputas (4.5).
6. **Publicar la página `terms`** antes de ningún pago; revisar el historial del repositorio público; paso de Docker para la IP real (S-04); S-13 y S-14; casilla `serviceMessageAck`.
7. **Decisión:** `copy.test.ts` prohíbe "cancelled", la ortografía australiana; la regex debería marcar "canceled" (6.4).
8. **Rondas de revisión por encima del tope de 3** por instrucción de Oscar: 8.5 y 4.5 cinco; 4.4, 4.6 y 6.4 de dos a tres. 4.5 se fusionó antes de que su verificador informara sobre `7f057c1` (después limpio, CI verde en la cabeza final); 4.6 se fusionó sin tercera pasada del revisor tras las correcciones (verificador, CI y pruebas); 6.2 se fusionó tras corregir una prueba inestable que halló el verificador.

## Prioridad al cerrar la fase 8 (2026-11-19)

Todo lo abierto, por importancia: seguridad y legal, luego corrección y por último pulido. Cada punto lleva su fuente; el detalle por fase está más abajo.

### Seguridad y legal

1. **Repositorio público** desde el 2026-11-19 (para que Actions volviera a correr tras un bloqueo de facturación). Revisar el historial por claves, correos o datos personales en `docs/`, fixtures y `deploy/`, y decidir si vuelve a privado. Fuente: `docs/decisions.md`; 8.5 no halló secretos en `git log --all -p`.
2. **IP real tras Caddy (S-04):** el paso de Docker de la guía es obligatorio antes de abrir; comprobarlo con dos conexiones y el monitor (`clientIp.privateAddressRequests` en 0). Si no, el límite por IP cuenta todo el sitio junto. Fuente: `docs/done/8.5.md`, `docs/BLOCKED.md`.
3. ~~**S-13 (pantalla de sesiones) y S-14 (segundo factor para clientes)** abiertos~~: resueltos por 10.3 (S-13 parcial). Fuente: `docs/security/asvs-review.md`.
4. **Publicar la página `terms`** antes de ningún pago: sin ella 3.5 se niega a iniciar pagos (`terms_unavailable`). Fuente: `docs/done/3.5.md`. **Borrador entregado por 12.3** (`pnpm api:cli content:legal-drafts`); sigue abierto hasta que Oscar lo revise, resuelva los `[TO CONFIRM]` y lo publique.
5. **Páginas legales provisionales:** sustituirlas y quitar el aviso de revisión pendiente. Fuente: `docs/done/8.1.md`. **Borradores de `terms`, `privacy` y `complaints` entregados por 12.3 (solo lo de los borradores);** el aviso de revisión pendiente sigue y solo lo quita quien tenga `content.legal.review`.
6. **Asignar los permisos nuevos** (hoy solo owner; ninguno es alcance de clave de API, varios piden step-up): lista completa en `docs/BLOCKED.md`, incluidos los de 7.x y 8.x. Fuente: `docs/done/7.close.md`, `docs/done/8.4.md`.
7. **Consentimiento de avisos (7.fix-2):** un aviso sin acuse exige consentimiento `marketing_email.v2`; quien dio el v1 debe retirarlo y volver a darlo para recibirlos (no hay datos reales aún). Fuente: `docs/done/7.fix-2.md`.
8. ~~**Casilla de `serviceMessageAck` en el panel: no existe**~~ (resuelta por 10.2), así que todos los avisos al cliente salen como marketing. Decidir si se quiere avisos de servicio. Fuente: `docs/done/7.fix-2.md`.
9. **Datos personales:** riesgo residual aceptado en la fase 0; 5.5 ya borra, pero restaurar una copia antigua resucita a los clientes borrados (`privacy:erasures-reapply`) y `?audience=full` lleva notas del personal. Fuente: `docs/done/5.5.md`.
10. **Pendientes de 8.5:** ZAP y SSL Labs contra el entorno de pruebas, `includeSubDomains` en HSTS (S-24), y para 9.x S-19 y ampliar la CSP y `Permissions-Policy: payment`. Fuente: `docs/done/8.5.md`.
11. **Antes de dinero real:** lista de arriba (3.3, 3.4, 4.x, 6.2, 6.4, 6.6 y 9.x están hechas contra simuladores y falsos; dinero retomado el 2026-11-19).

### Corrección

12. ~~**Prueba inestable `pending_collections_skip_paid_lines`** (y `payments/flow.test.ts` «drive against expiry»): fallan por datos acumulados o carreras ajenas y pasan al repetir. Aislarlas con su propio estado.~~ **Resuelta** (10.4 y 11.2: orden fijado por barrera, `bookingIds` en `dashboard.test.ts`, 20 de 20 seguidas). Fuente: `docs/done/7.fix-2.md`, `11.2.md`.
13. ~~**Consulta de atrasos de automatizaciones O(n^2)** con una cola grande.~~ **Resuelta** (11.3: 1000 pendientes dentro del tiempo marcado, mismas decisiones). Fuente: `docs/done/7.fix-2.md`, `11.3.md`.
14. **Base de precio de 6.3 con las reglas actuales:** una regla posterior se aplica en silencio a lo añadido; confirmar o exigir congelar la base. Fuente: `docs/done/6.3.md`.
15. ~~**`stackable` por defecto `false`**~~ (confirmado el 2026-11-29) en reglas y códigos: confirmar o cambiar. Fuente: `docs/done/2.2.md`.
16. ~~**`instantBooking`** es una función del brief sin dueño~~ (resuelta por 10.4) (2.4, 3.1, 3.2, 3.5, 5.1): decidir si se crea una tarea de riesgo alto. Fuente: `docs/done/5.close.md`.
17. **Límites conocidos:** 5.5 (copias antiguas, `audience=full`, archivados sin usuario), 5.6 (desfase consumido con pago en curso, sin recordatorios de vencidos, sin pantalla de desfases), 6.3 (recordatorio `failed` si llega un cambio, crédito manual), 6.5 (solo al liberarse plazas, «el primero al que le cabe», sin prueba del reintento por interbloqueo) y 7.2 (dos formatos de ejemplo, sin pantalla). Fuente: `docs/done/5.5.md`, `5.6.md`, `6.3.md`, `6.5.md`, `7.2.md`.
18. **Informes (7.fix-1):** ~~índice sobre `bookings."requestedAt"` aplazado (pide migración)~~ (hecho, 0044, justificado con EXPLAIN en 11.3); sigue abierto: el fallo de un informe no deja ejecución. Fuente: `docs/done/7.fix-1.md`, `11.3.md`.
19. **CI:** `ci.yml` fijado a `ubuntu-24.04` (PR #48) por `pg_restore` y `transaction_timeout`; quitar el pin al subir PostgreSQL y comprobar `backup.test.ts`. Fuente: `docs/done/fix-ci-runner-pin.md`.
20. **Sin verificar:** Docker, Caddy, TLS y `rclone` reales; correo real; lector de pantalla, móvil real y Lighthouse sobre un sitio desplegado. Fuente: `docs/done/8.5.md`, `8.6.md`, `8.3.md`.
21. ~~**Filas de auditoría de exportaciones grandes (7.fix-3):** unos 175 KB por exportación de 5000 corredores y `GET /admin/audit` devuelve hasta 200 filas sin paginar.~~ **Resuelta en la API** (11.3: fila de ~300 bytes con las plazas en `organiser_export_places`; `/admin/audit` pagina por cursor, máximo 50). **Pendiente de Oscar:** el «cargar más» de la auditoría en la web no se hizo (no hay pantalla de auditoría en `apps/web`; fase futura). Fuente: `docs/done/7.fix-3.md`, `11.3.md`.
22. **Límites de exportación para organizadores en memoria (7.2):** se pierden al reiniciar y se multiplican por instancia; el límite por IP es de 100 archivos/hora (no 10), por usuario 10 y comprobaciones 60. Fuente: `docs/done/7.fix-3.md`.
23. **Informes semanales con un periodo distinto de 7 días** ahora envían 7 días; los días de un envío con el calendario cambiado (`MAIL_NOT_SENDABLE`) no los cubre el siguiente y solo avisa el monitor `mail_failed`. Fuente: `docs/done/7.fix-4.md`.
24. **`appliesTo.years` se quitó** de los formatos de exportación: solo queda `raceSlugs`. Fuente: `docs/done/7.fix-3.md`.
25. **Pruebas inestables vistas en CI:** ~~`apps/web/e2e/customer-area.spec.ts:205` (`getByText('Ada')`, otra vez)~~ (resuelta, 10.fix-1) y `apps/api/test/ops/backup.test.ts` (una vez, la frase de contraseña errónea dio «not a Marathon Trips backup» en lugar de «cannot decrypt»; pasó al repetir; sigue pidiendo superusuario de PostgreSQL en los hilos). Fuente: CI de las PR #66 a #68.

### Pulido

26. **Idiomas (8.2):** `es-ES` ~~parcial~~ completo desde 10.5 pero sin revisión nativa, y apagado; ~~el compose de producción no pasa `ENABLED_LOCALES`~~ (resuelto, 11.1: build y contenedor web, por defecto `en-AU`; reconstruir con `up -d --build` al cambiarlo); panel, correos, recibos y PDF solo en inglés por decisión de Oscar (2026-11-30). Sigue abierto: revisión nativa y `ENABLED_LOCALES=es-ES`. Fuente: `docs/done/8.2.md`, `11.1.md`.
27. ~~**`apps/web/src/lib/amendments.ts`** mete zod en el navegador de cuenta y admin; hacer como con `checkout.ts`.~~ **Resuelta** (11.4: también `travellers.ts`, `bpsToText` y `cancellation.ts`; páginas de cliente de ~1180 a ~595 kB). El presupuesto de JavaScript del e2e solo lo confirma CI. Fuente: `docs/done/8.3.md`, `11.4.md`.
28. **E2E frágil:** `getByText('Ada')` en `apps/web/e2e/customer-area.spec.ts` (~línea 182, y `:205`) es una subcadena sin distinguir mayúsculas y falló una vez contra texto aleatorio. Apretarla en una decisión aparte. Fuente: `docs/done/5.7.md`.
29. ~~**Prueba del limitador (nit):** falta el caso espejo del desempate por id en `apps/api/test/modules/automations/automations.test.ts`.~~ **Resuelta** (11.2: caso espejo y caso del limitador por hora). Fuente: `docs/done/7.fix-2.md`, `11.2.md`.
30. ~~**Plantillas por redactar** antes de activar: `payments.balance_reminder` (y `balanceReminderOffsetsDays`), `automations.customer_notice_1..3` y `automations.staff_notice`.~~ **Redactadas** en inglés australiano (11.5, con pruebas); **Oscar debe leer los seis textos en Plantillas antes de activar reglas con correo y recordatorios de saldo.** Fuente: `docs/done/7.close.md`, `5.6.md`, `11.5.md`.
31. **Auditoría de accesibilidad propia** en lugar de `axe-core` (MPL-2.0): cambiar si Oscar acepta la licencia. Fuente: `docs/done/8.3.md`.
32. ~~**Prueba `organiser-exports/exports.test.ts:470`** desestructura `audits()` sin `orderBy`.~~ **Resuelta** (11.2: orden por `occurredAt` e `id`, elección por `raceDistanceId`). Fuente: `docs/done/11.2.md`.
33. **Caracteres de fórmula de ancho completo** no se guardan en CSV (se cree inocuo en Excel y LibreOffice; sin verificar). Fuente: `docs/done/7.fix-5.md`.
34. **Borde teórico de CSV:** un valor que acaba en `;` en la última columna, abierto con un lector con `;`. Fuente: `docs/done/7.fix-5.md`.

## Recorridos que conviene hacer a mano

- [ ] Como administrador: crear una carrera con paquete, publicarla, gestionar una solicitud. (Fase 1: el alta y la publicación hasta verla en la web ya las recorre la e2e `create_publish_and_view_race`; falta a mano la solicitud.)
- [ ] Como cliente: alerta, configuración, solicitud, depósito, datos de viajeros, saldo y documentos.
- [ ] Entrar como propietario con contraseña y TOTP con `docker compose up` (el log de `api` imprime las credenciales demo) y probar `/admin/tasks`.
- [ ] Antes de abrir al público: seguir `docs/deploy/guide.md` en un entorno de pruebas, comprobar la IP real tras Caddy y repetir `verify-restore.sh` en el servidor.

## Decisiones tomadas sin ti

Lista completa, con motivo, en `docs/decisions.md` (filas del 2026-11-12) y, con la alternativa y cómo deshacerla, en el apartado «Decisiones tomadas sin Oscar» de cada `docs/done/N.M.md`. Las que más conviene mirar: adaptadores propios en lugar de Hyperswitch; autenticación propia en lugar de Better Auth; servidor único en Sídney con Caddy; automatizaciones que no aprueban ni cancelan reservas.

## Construido sin verificar

- Fase 0: Docker no existe en el entorno de los hilos, así que `compose-smoke` solo se ha visto pasar en CI (servicios sanos); el contenido de los datos demo dentro del compose se comprueba en 0.fix-2. Envío real del enlace mágico a Mailpit (solo emisor falso y servidor SMTP falso en proceso). Adaptador S3 de archivos no construido. Migraciones 0002 a 0006 escritas sin motor de Prisma local; `prisma migrate diff` de CI las valida.
- 8.6 y 8.7: `docker compose` de producción, Caddy, la imagen de copias, `rclone` y la subida real; los pasos de la guía no se han seguido en un servidor.
- Accesibilidad: contraste y foco comprobados en cifras y marcado; las e2e de Playwright usan roles y etiquetas, pero **nada se ha probado con lector de pantalla** (0.3, 0.5, 0.6).
- Fase 9: eWAY, Airwallex, Stripe BNPL, Afterpay, Klarna y Zip, enteros (A1 a A14 de eWAY, A1 a A25 de Airwallex, A1 a A16 de pay later); el flujo semanal de 9.4 solo se ejecutó en vacío (sandbox omitido).
- Fase 1: lector de pantalla, teclado completo, contraste, foco y 320 px de las páginas públicas y del panel nuevo, solo comprobados en marcado, etiquetas y roles (1.2, 1.3). Rich Results Test de Google y depurador de Open Graph sin ejecutar (1.4: sin salida a esos servicios; solo curl del JSON-LD, las etiquetas y la imagen 1200x630). La migración 0006 se escribió sin motor de Prisma; la validó CI (`migrate diff`).

## Riesgos aceptados y pendientes (fase 0)

Ordenados por importancia.

1. **Datos personales, riesgo residual aceptado** (decisión del revisor y del plan, sección 4.9 del plan de 0.1). El diseño anota cada campo como `@pii`/`@nopii`/`@secret`, audita sin texto libre y borra desde el registro de entidades con `customerLink`, pero el borrado completo (5.5) aún no existe y las tablas inmutables conservan lo mínimo por obligación legal (7 años). Se acepta hasta la fase 5; revisar antes de abrir al público.
2. **Límite por IP y `TRUST_PROXY`.** Los contadores van en memoria (válidos con una instancia de API) y, con la web como proxy, cuentan todo el sitio junto hasta fijar `TRUST_PROXY` y `WEB_TRUSTED_PROXY_HOPS`. Pendiente de la comprobación manual tras Caddy (`docs/BLOCKED.md`).
3. **Minores del revisor de 0.3 aún abiertos** (los tres, tal como los transmitió el coordinador; el informe del revisor no está en el repositorio): el arnés de pruebas de rutas `self` es ciego a `@Req`; carrera al añadir un titular a un rol; el orden de bloqueo no sigue del todo la sección 6.3 de la arquitectura. La ronda 2 del revisor de 0.3 figura como pendiente en su `done`.
4. **Pruebas que dependen de una base propia por hilo.** Las que desactivan a todos los owners (`admin.test.ts`) y el monitor de 8.6 parten de una base sin otros hilos; dos hilos con la misma base se pisan. Hoy se evita por convención (0.fix-1); en CI cada ejecución tiene su base.
5. **Desviación de «Sin código» en 0.1.** `scripts/check-dependency-table.mjs` (solo lectura, sin dependencias) se escribió en la tarea de arquitectura para comprobar la tabla de `docs/autonomous.md`; 0.2 lo añadió a `pnpm lint`. Se acepta; ver `docs/done/0.1.md`.
6. **Revisión del plan 0.1 con ronda 18 «aprobar con cambios».** Los 8 hallazgos abiertos son vinculantes desde que se retomó el dinero (2026-11-19); el plan los reparte por tarea.
7. **Investigación 0.7 incompleta.** 31 de 38 pasarelas sin confirmar la política de viajes, y casi todas sin confirmar sole trader, liquidaciones y retenciones; cada fila conserva su fuente y fecha.

## Revisión por fase

### Fase 0 (cerrada con 0.fix-2 pendiente)

Sección «Revisión de Oscar» de `docs/phases/phase-0.md`, con su estado:

- Aprobar el plan de 0.1: en modo autónomo lo revisó el subagente revisor (18 rondas, aprobar con cambios); conviene leer `docs/plans/phase-0-architecture.md`, secciones 9 y 11 y «Aparcado: dinero».
- Leer el informe del `reviewer` de 0.3: ronda 1 aprobar con cambios (corregidos, plan §10); ronda 2 pendiente según su `done`. Ver el riesgo 3.
- Decidir orquestador de pagos y alojamiento con la investigación de 0.7: propuesto adaptadores propios y servidor único en Sídney (`docs/decisions.md`); confirmar o cambiar.
- Pedir a Stripe confirmación escrita sobre «travel reservation services»; preguntar a Pin y eWAY por sole trader y viajes.

### Fase 1 (cerrada; `WEB_ORIGIN` resuelto)

Sección «Revisión de Oscar» de `docs/phases/phase-1.md` y menores abiertos, tal como constan en `docs/done/`:

- Cargar tres carreras reales de ejemplo a mano en el panel y anotar qué resulta lento o confuso (criterio de la fase; 1.2). Mirar también las tres carreras demo tras `pnpm db:seed`: deben verse claramente como demo (1.5).
- Mirar el buscador y la página de carrera con carreras cargadas (1.3), y una carrera compartida por enlace cuando haya despliegue; la imagen para compartir es provisional, marca sobre fondo oscuro y sin fotos (1.4).
- Contenido pendiente por falta de modelo o de datos: la guía de carrera solo muestra lo que hay en la API (sin recorrido, clima ni consejos; 1.3); `FAQPage` sin preguntas y `Offer` sin precios públicos (1.4); filtros por precio, tipo de entrada, estado y continente (1.3); el panel no edita otros idiomas que `en-AU` y no hay botón de alerta en la web, que es de 5.3 (1.2, 1.3).
- **`WEB_ORIGIN` también al construir (resuelto por `1.fix-1`, PR #29).** Hallazgo del cierre: `docker/Dockerfile` construye la web sin `WEB_ORIGIN` y `deploy/docker-compose.prod.yml` no lo pasa a la web en ejecución, así que las canónicas, `hreflang`, Open Graph y JSON-LD de las páginas estáticas saldrían con `http://localhost:3000` (`apps/web/src/lib/site.ts`; solo `robots.txt` lo lee por petición). Propuesta de tarea **1.fix-1** (bajo, Sonnet): `ARG`/`ENV WEB_ORIGIN` en la etapa de construcción, `build.args` y `environment` en el compose de producción, ampliar `scripts/check-deploy-config.mjs` y una prueba que falle si falta. No es un criterio de la fase 1; sin Docker en los hilos solo la comprobará CI.
- El sitemap falla (error de construcción o de petición) si el catálogo no responde, en lugar de publicarse sin carreras (decisión de 1.4): la guía de despliegue debería avisar de que la API debe estar sana al construir la web.
- Limitaciones locales vistas en el cierre: `test/ops/backup.test.ts` pide un superusuario de PostgreSQL y no corre en los hilos (12 omitidas, por eso `pnpm check:no-skipped` falla en local); lo cubre CI, que está en verde en `main`.

#### Llegados de la tarea 2.1 (motor de precios, fusionada)

- **Riesgo residual M3:** cerrar un paquete, cambiar quién toma un extra o su obligatoriedad y reabrirlo cambia el total sin step-up (dos acciones auditadas; reabrir pasa las puertas). Si 2.2 se fusiona con `pricedTerms` (plan `docs/plans/2.2-pricing-rules-promo-codes.md`, §6; hoy solo en la rama de 2.2), las versiones publicadas guardan los términos de extras con que se fijó el precio y la puerta de apertura los compara, lo que lo resuelve; hasta entonces sigue abierto.
- **`stackable` por defecto `false`** en reglas y códigos (plan de 2.2, §15 punto 11): es una decisión de negocio para Oscar. Un recargo que deba sumarse a otros (temporada alta y suplemento individual) hay que marcarlo apilable a mano; confirmar o cambiar el valor por defecto.
- El revisor de código de 2.1 aprobó en la ronda 3 (PR #19); queda como menor M3 (arriba), que resolverá 2.2 (PR #27) al fusionarse; hasta entonces sigue abierto.
- Quedan para 2.2: enumeración de códigos (M10: límite por IP ya puesto y respuesta `invalid` única); duplicar paquete (1.2) no copia precios; `depositSchema` del catálogo da 500 con importes no numéricos (zod 4 ejecuta el `refine` aunque falle el `regex`).
- **Pantallas del panel de precios, reglas y códigos:** no existen (2.1 solo tiene API; ni 1.2 ni 2.2 las incluyen). Propuesta de tarea **2.2b** (medio, Sonnet): pantallas de versiones de precio y tarifas, reglas y códigos promocionales, con vista previa de cotización. Hasta entonces los precios solo se cargan por la API; `Prices are not shown yet` sigue visible en la vista previa.

### Fase 2 (cerrada)

Sección «Revisión de Oscar» de `docs/phases/phase-2.md` y lo que dejan los `docs/done/2.*.md`:

- **Criterios (7 de 7 con prueba automática; CI verde en `main`).** Motor de precios con tablas (2.1, 2.2: `engine-tables.test.ts`, `engine-2.2.test.ts`); cambiar un precio no altera la solicitud (2.4: `price_change_does_not_alter_snapshot`); última plaza (2.4: `two_requests_last_place_one_wins`, `concurrent_requests_never_oversell`); transición no permitida (2.4: `booking_state_event_matrix`, `booking_status_trigger_matrix`); la web no envía importes (2.1 `quote_request_rejects_amount_fields`, 2.3 `builder.test.ts`, 2.4 `client_amount_field_rejected` y `request_body_has_no_money_keys`); e2e buscar, configurar, solicitar y gestionar (2.5: `search-configure-request-manage.spec.ts`; panel de precios 2.2b: `pricing-panel.spec.ts`); confirmación que dice «solicitud» (2.4: `confirmation_page_says_request_not_booking`; lista de espera 2.6: `waitlist_page_says_waiting_list_not_booking`).
- **Revisión de Oscar de la fase:** leer `engine-tables.test.ts` y `engine-2.2.test.ts` como tarifa y comprobar tres casos a mano; leer los informes del `reviewer` (resumidos en cada `done`: 2.1 aprobar en la ronda 3, 2.2 y 2.4 en la ronda 2, 2.5 en la ronda 3, 2.6 corregido tras la ronda 1, 7.5 en la ronda 2).
- **Permisos que debe asignar Oscar** (solo los tiene owner y ninguno es alcance de clave de API): `common.customField.publish` (con step-up; los roles que hoy gestionan campos no lo reciben solos, 7.5), `waitlist.entry.read` (2.6) y los permisos de reservas y CRM (2.4, 2.5).
- **Decisión de negocio:** `stackable` vale `false` por defecto en reglas y códigos (2.2); un recargo que deba sumarse a otros hay que marcarlo apilable a mano. Confirmar o cambiar el valor por defecto.
- **Menores de 8.4 aún abiertos:** la resolución DNS queda fuera del plazo de 10 s; la guía de despliegue debe aclarar qué pasa con las entregas pendientes; los webhooks de una persona desactivada siguen enviando ids de evento; el preflight CORS solo se prueba en la API; la rama de producción del reclamo no tiene e2e; faltan la FK `createdById` y la columna de versión en algunas tablas.
- **Para el monitor de 8.6:** contador de códigos promocionales desconocidos (pendiente desde 2.2).
- **Para 5.5 (borrado y anonimización):** tras anonimizar, `userId` sigue enlazado y esa cuenta recibe 409 `customer_closed` siempre; un `Customer` borrado sin usuario con el mismo correo da `customer_conflict` permanente (2.4). `WaitlistEntry` se redacta, no se borra (2.6). El texto de las notas entra en `AuditPiiValue` (2.5).
- **Para 3.2 (de 3.1):** añadir el gancho `expire` (`hooks.ts` solo admite approve|cancel; sin él el disparador rechaza `approved → expired`); la reserva sigue `approved` tras el depósito hasta 3.2; el reproceso manual de webhooks fallidos desde el panel no existe hasta 4.1; la única forma de crear la cuenta del simulador es `payments:simulator-account`. 3.1 absorbió parte de 3.2 (plan, intentos y registro de cobros): la fila 3.2 de `docs/autonomous.md` quedó ajustada.
- **Límites conocidos:** la clave de idempotencia K2 no se guarda en la rama «entrada viva» de la lista de espera (2.6); los paquetes en `waitlist` o `sold_out` no admiten lista de espera por esa ruta (2.6; sold_out es de 6.5); topes por cliente de 3 solicitudes abiertas y 12 plazas retenidas (2.4; el segundo puede frenar grupos grandes); las páginas públicas no pintan aún los campos personalizados, solo la API pública (7.5); aceptar un presupuesto respeta el precio cotizado hasta `expiresAt` (2.5); las aprobaciones no caducan hasta 3.2 y un paquete agotado no pasa solo a `sold_out` (2.4).
- **Sin verificar:** `prisma migrate diff` de las migraciones 0007 a 0017 (sin motor local; lo valida CI); lector de pantalla y teclado completo del panel de precios y del constructor (2.2b, 2.3).
- **Rama remota obsoleta** `task/8.1-web-foundation`: borrar a mano (`docs/BLOCKED.md`).

### Fase 3 (cerrada; 3.3 y 3.4 hechas el 2026-11-19, ver "Fase 4 y dinero")

Hechas 3.1, 3.2, 3.5 y 3.6, solo contra el simulador; 3.3 (Stripe) y 3.4 (PayID) reabiertas el 2026-11-19, aún no hechas. Evidencia en `docs/done/3.1.md`, `3.2.md`, `3.5.md` y `3.6.md`. Llegan también 5.4, 6.5, 7.3, 7.4 y 7.6, fusionadas fuera de su fase.

- **Revisión de Oscar de la fase:** pago de prueba completo y claves de Stripe, imposibles hasta que 3.3 y haya sandbox real. Mientras tanto, publicar la página `terms` en el panel y probar el checkout con el simulador (`payments:simulator-account`).
- **Permisos que debe asignar Oscar:** ver `docs/BLOCKED.md` (`bookings.booking.confirm`, plantillas, reclamaciones, fechas clave, automatizaciones).
- **Límites conocidos de 3.2:** `PaymentLink` pasa a 5.1 y los recordatorios a 5.6; la aprobación automática `instantBooking` queda para 5.1/3.5. Menor: si un intento termina como `not_live` entre dos transacciones, el cliente recibe 409 `payment_attempt_in_progress` aunque no haya nada vivo (reintentar funciona). Corregido: se perdía el error original en un fallo de cobertura.
- **3.5:** las condiciones son la página publicada `terms`; `legalReviewPending` no bloquea el pago; la web solo admite redirección http a localhost cuando se sirve desde localhost, mientras la API admite más en los adaptadores de prueba.
- **6.5:** solo se ofrece al liberarse plazas (no al subir la capacidad ni al unirse); «el primero al que le cabe» puede dejar esperando a un grupo grande; `inventory_movements` no referencia la entrada; una entrada con oferta se redacta, no se borra (5.5 debe bloquear al cliente `FOR UPDATE` y reintentar 40001); el camino de reintento por interbloqueo no tiene prueba.
- **7.4:** los datos se toman al despachar; `call_webhook` ejerce un permiso con step-up en segundo plano sin sesión (decisión documentada); los correos al cliente son transaccionales (respetan supresión y rebotes, sin enlace de baja).
- **7.3:** antelación fija de 7 días y una tarea de saldos por edición y día. **7.6:** plazos por defecto de 2 y 30 días; sin adjuntos (no hay ruta de subida); `GET /admin/complaints/owners` enseña el correo del personal a quien tenga `manage`.
- **Proceso:** un verificador ejecutó por error `docker/db/init/01-roles.sql` (tiene `\connect marathon_trips`) contra la base local de desarrollo `marathon_trips`; es idempotente y no se borró nada. Ahora se les dice que creen su propia base a mano, sin ese archivo.
- **Sin verificar:** `prisma migrate diff` de 0018 a 0023 (sin motor local; lo valida CI); `backup.test.ts` (pide superusuario); lector de pantalla del checkout y de los paneles nuevos; `test:sandbox` contra un sandbox real.

### Fase 4 y dinero (cerrada, `docs/done/4.close.md`; incluye 3.3, 3.4, 6.2 y 6.4)

Sección «Revisión de Oscar» de `docs/phases/phase-4.md`: crear, pausar y retirar una cuenta de pasarela a mano y leer los informes del `reviewer`. Los 8 criterios cumplen con prueba automática, contra simuladores y falsos.

- **4.1:** nada ata una cuenta a su identidad en la pasarela (rotar una cuenta activa a la clave de otra cuenta de Stripe autentica); `manage` y `manageCredentials` se pueden asignar a cualquier rol; `createStripeTestAccount` inserta cuentas activas sin prueba de conexión.
- **4.2:** un cliente cuyo intento vivo coincidió con la caída de la pasarela sigue bloqueado en esa reserva hasta que conteste (P2 intacto; el aviso `live_attempts_on_unreachable_account` lista esas reservas).
- **4.3 (PayPal):** cancelar la reserva justo antes de la captura deja un cobro tardío (se registra); un 422 desconocido en `drive` vuelve a mandar a PayPal sin `failureCode`; la tarea de M2 enlaza al WebhookEvent, no al pago ni a la reserva; una captura con 401/404 se reintenta sin fin y el intento sigue vivo hasta la tarea de 24 h. Quien elige "Card" puede acabar en la página de PayPal.
- **4.4 (Pin):** contrato enmendado por capacidad (`preCardSession` da `NO_GATEWAY_EVENT` y `refundEventOurId: 'via_retrieve'`, solo `CardSessionProvider`; precedente: sujeto de Stripe en `subjects/stripe.ts:119`); un estado de webhook desconocido queda `ignored` sin tarea; sin FK de pago, reserva ni reembolso en las tablas de sesiones de tarjeta; la `returnUrl` lleva la referencia de la reserva; `settle` no relee sesiones `succeeded`; un 3-D Secure abandonado bloquea la reserva hasta la tarea de 24 h; decidir si se aceptan tarjetas sin 3-D Secure.
- **4.5:** ventana de `resolve`; si se pierde el webhook final de una disputa conocida, el barrido diario la aplica desde 21.6 (con Stripe, solo contra un Stripe falso); no descubre una disputa de Stripe cuyo webhook de apertura se perdió; `courtesy_refund_lowers_total_without_reopening_balance` sin tarea dueña (seguimiento); seguimiento de reembolsos externos. Un pago en disputa no se reembolsa; el paquete de pruebas no se envía por API.
- **4.6:** Stripe y PayPal no listan actividad (el informe dice "fees not imported"); el consumidor espera al barrido horario; la tarea de atraso trata `mismatch` y `partial` como correctos; `fundsAfterMinor` por `createdTxId` (ver arriba); sin exportación CSV; sin e2e propios.
- **6.4:** la penalización por encima de lo cobrado no se reclama; la fecha de una solicitud bloqueada vale 14 días; ruta `operator_cancelled`; los reembolsos los envía el personal; el editor de tramos de importe fijo solo admite AUD.
- **6.2:** solo registra pagos ya hechos, no envía dinero; desviaciones D2 (`CostItem` sin `mode`), D3 (sin conversión de moneda; pasa a 6.6), D4 y D7; el catálogo en-AU entero va en el JavaScript público y el presupuesto de bytes no tiene margen: tarea para sacar `admin.*` (mirar el PR de 6.6).
- **Observaciones de 3.3 y 3.4:** variantes de referencia como "MT ABC123"; `.rejects.toThrow()` sin mensaje en `manual.test.ts:385`; colisiones de ID de extracto entre bancos; cursor guardado antes de las tareas; `paymentLedgerCheckCursor` editable desde el panel; prueba inestable `flow.test.ts:597`; `ledger.test.ts` no se repite sobre la misma base.
- **Tareas de seguimiento a registrar:** (a) sacar `admin.*` del JavaScript público; (b) reembolso de cortesía de 4.5; (c) registrar reembolsos externos; (d) verificación por sandbox de cada pasarela cuando Oscar dé cuentas.
- **Sin verificar:** `test:sandbox` de las tres pasarelas, e2e de recibos y conciliación, script real de Pin, `prisma migrate diff` (solo CI) y `backup.test.ts`.

### Fase 5 (cerrada, `docs/done/5.close.md`)

Sección «Revisión de Oscar» de `docs/phases/phase-5.md`: hacer el recorrido completo como cliente y como administrador con un paquete realista; no abrir la fase 6 antes. Los cinco criterios cumplen con prueba automática (`rehearsal.spec.ts` y las de 5.1 a 5.6, contra el simulador, sin recibos ni reembolsos).

- **Límites conocidos de 5.5:** restaurar una copia antigua resucita a los clientes borrados; hay que volver a aplicarlos con `privacy:erasures-reapply` (guía en `docs/deploy/guide.md`). La exportación `?audience=full` lleva notas del personal (solo owner; revisarla antes de enviarla). Un cliente archivado creado por el personal y sin usuario solo se borra desde la ficha.
- **Límites conocidos de 5.6:** el desfase se consume si hay un pago en curso al enviar; no hay recordatorios de vencidos (los ve el panel); no hay pantalla para editar los desfases (`balanceReminderOffsetsDays`, lista vacía = apagado). El panel suma todos los pagos en cada carga (vale con el volumen actual).
- **Decisiones de 5.1 a 5.6:** enlaces de pago de un solo uso (caducan a los 7 días o al vencer el depósito, solo al correo de la reserva); documentos generados al pedirlos; datos mínimos de viajeros sin pasaporte ni datos médicos; borrado solo por owner con step-up y 409 con viaje o dinero vivo; la baja de marketing también suprime las alertas.
- **Sin verificar:** correo real (solo buzón de pruebas), lector de pantalla, `compose-smoke` solo en CI, borrar a un cliente de punta a punta (pide un viaje terminado). El revisor de 5.2 no tuvo ronda final.

### Fase 6 (cerrada el 2026-11-20, `docs/done/6.close.md`; incluye 6.2, 6.4 y 6.6)

Sección «Revisión de Oscar» de `docs/phases/phase-6.md`: simular un viaje con un cambio y una cancelación y comprobar los números a mano. Ya se puede hacer entera, contra el simulador: un cambio (6.3) con su diferencia, una cancelación con penalización y reembolso (6.4) que promociona a la lista de espera (6.5), costes y pagos a proveedores (6.1, 6.2) y el resultado por viaje con su CSV (6.6). Los cuatro criterios cumplen con prueba automática; dos con matiz (cupo contratado del proveedor y comisiones, abajo).

- **Límites conocidos de 6.5:** solo se ofrece al liberarse plazas (no al subir la capacidad ni al unirse con hueco); «el primero al que le cabe» puede dejar esperando siempre a un grupo grande; el correo de oferta es texto simple (sin plantilla 5.4) y sin recordatorio previo; el panel de la lista es de solo lectura; `inventory_movements` no referencia la entrada; el camino de reintento por interbloqueo no tiene prueba.
- **Límites conocidos de 6.3:** si un cambio llega entre que se encola un recordatorio y se envía, ese correo queda `failed` y ese desfase se pierde (quedan el siguiente, la lista de cobros y la tarea de vencido); el crédito pendiente es una tarea manual; los cambios del cliente están apagados por defecto (`customerAmendmentsEnabled`, activar en Ajustes cuando se quiera); el estado se comprueba por disparador al insertar el cambio, no en `mt_booking_guard`.
- **Límite de 6.1:** el cupo contratado solo se compara con el stock, no se decrementa al cancelar; el panel no tiene e2e de navegador.
- **Sin verificar:** `prisma migrate diff` de 0009, 0022 y 0029 (solo CI), lector de pantalla.
- **6.2:** solo registra pagos ya hechos, no envía dinero; D2 (`CostItem` sin `mode`), D3 (sin conversión de moneda; el hallazgo 3 pasó a 6.6 y está probado), D4 y D7 (fórmula de "dinero a reservar", ver arriba); un coste de 0 da 422; sin formulario de cuotas en el panel (la ruta sigue); el catálogo en-AU entero iba en el JavaScript público con el límite sin margen.
- **6.4:** penalización por encima de lo cobrado no se reclama; solicitud bloqueada vale 14 días; `approved` y `requested` no retienen nada; reembolsos los envía el personal; editor de importes fijos solo en AUD; sin correos de cancelación; cancelación online apagada.
- **6.6:** resultado por viaje y moneda, previsión de caja por fecha de Brisbane (saldo desde 0, solo fechas con movimientos) y CSV para el contable con permiso, step-up y auditoría; sin comisiones importadas, sin GST; un solo caso de mutación del límite de Brisbane no se hizo a mano; catálogo `admin.*` separado del JavaScript público.
- **Sin verificar (6.2, 6.4, 6.6):** `prisma migrate diff` de 0038 a 0040 (solo CI), `backup.test.ts`, e2e de cancelación y de 6.6 y el presupuesto de JavaScript (los cubre CI), lector de pantalla.

### Fase 7 (cerrada, `docs/done/7.close.md`)

Sección «Revisión de Oscar» de `docs/phases/phase-7.md`: crear dos automatizaciones reales y un informe que usarías cada semana. Probar también una reclamación y el calendario de fechas clave (antelación fija de 7 días).

- **Límites conocidos:** 7.2 solo trae dos formatos de ejemplo de organizador (los reales se desconocen) y no tiene pantalla en el panel; 7.7 no tiene prueba unitaria de la exclusión de reservas demo (`NOT b."isDemo"` en `engine.ts`; la existente cubre solo carreras demo); 7.1 solo incluye reservas con depósito pagado y sitúa en un día los traslados con fecha `AAAA-MM-DD`; 7.3 antelación fija; 7.4 sin transiciones de estado ni eventos de pagos; 7.5 las páginas públicas aún no pintan los campos personalizados; 7.6 sin adjuntos y `GET /admin/complaints/owners` enseña el correo del personal a quien tenga `manage`.
- **Revisiones de Opus:** hechas las de 7.2, 7.4 y 7.7; sus puntos están en 7.fix-2 a 7.fix-5.
- **Sin verificar:** envío real de correo, lector de pantalla.

### Fase 8 (cerrada, `docs/done/8.close.md`)

Sección «Revisión de Oscar» de `docs/phases/phase-8.md`: leer el informe de seguridad (`docs/security/asvs-review.md`) y seguir la guía de despliegue en un entorno de pruebas. Los cinco criterios cumplen con prueba automática; sin tareas `8.fix-N`.

- **8.2 (idiomas y `hreflang`):** `es-ES` es parcial (cabecera, pie, inicio, carreras, FAQ y legales) y está apagado por defecto; componentes de cliente y panel en inglés; el compose de producción no pasa `ENABLED_LOCALES`. Revisar `messages/es-ES.json` antes de activarlo. Sin verificar: lector de pantalla con `lang` mixto y cookies bloqueadas.
- **8.3 (accesibilidad y rendimiento):** `amendments.ts` (6.3) mete zod en cuenta y admin. Sin verificar: lector de pantalla, móvil real, Lighthouse desplegado y páginas con sesión.
- **8.5 (seguridad):** 24 hallazgos, 3 altos corregidos; S-04 solo se ve en el servidor; S-13 y S-14 abiertos. Necesitó 5 rondas de revisión (más de las 3 habituales, por instrucción de Oscar). Migración 0031.
- **7.fix-1 y 7.fix-2:** informes y automatizaciones corregidos tras la revisión de 7.4; migración 0030. Ver puntos 7, 8, 13, 14 y 19 de la lista de arriba.

### Fase 9 (cerrada, `docs/done/9.close.md` y `docs/done/9.fix-1.md`; 9.1 a 9.4)

Sección «Revisión de Oscar» de `docs/phases/phase-9.md`: pedir el sandbox de cada proveedor que lo exija y no activar ninguna pasarela en real sin confirmación escrita. Hechas 9.1 eWAY (#84), 9.2 Airwallex (#86), 9.3 Stripe pay later (#87) y 9.4 prueba semanal (#85). Criterios: 1 y 2 cumplen con prueba, 3 cumple, 4 PARCIAL por cambios en el núcleo (13 archivos) y el de 9.4 cumplido solo tras `9.fix-1` (#89).

- **9.1 eWAY:** `gatewayEvents: 'none'` (sin webhooks), 3-D Secure antes del cargo, página `/pay/secure-fields/[ref]`, migración 0041. Sin verificar: A1 a A14, códigos de respuesta, `Cerberus` y la CSP. D1 condicional (viajes, sole trader).
- **9.2 Airwallex:** Checkout Session con `merchant_order_id` como referencia; importes decimales exactos; sin migración ni cambios del núcleo. Sin verificar: A1, A2, A8, A19, A20, A25 y `REFUND_GET_RETURNS_METADATA`. Descartes: Westpac PayWay (9.2-F1), BPOINT, Adyen, Checkout.com, Square, NAB.
- **9.3 Stripe pay later:** `stripe_bnpl` con su propia cuenta de Stripe, AU, AUD, A$1 a A$5.000, nace apagado; núcleo tocado mínimamente (ver punto 6 de la prioridad). Sin verificar: A1 a A16.
- **9.4:** el flujo semanal tenía YAML inválido; corregido en `9.fix-1` (#89): `weekly.test.ts` ahora lo parsea y el flujo incluye los secretos de Airwallex y `stripe_bnpl`. Ejecución manual verde (run 45639435770), sin adaptadores `verified` que probar.
- **Sin verificar:** `prisma migrate diff` de 0041 (solo CI), e2e (CI); CI de `main` en `3a0597e` seguía en curso al redactar esto (el de `7be4588` pasó).

### Lecciones de proceso (fases 5 a 9)

- Cada verificador y revisor debe usar su propia base nueva y nunca `scripts/db-init.sh`. Más de una vez se ejecutó el SQL de roles sin la línea `\connect`, de modo que los `REVOKE`/`GRANT` sobre `marathon_trips` corrieron en la base de mantenimiento (idempotente; no se tocaron datos).
- Playwright reutiliza servidores existentes fuera de CI: varias ejecuciones e2e locales de distintos hilos se enganchan a los servidores de otros y fallan sin motivo. Manda la e2e de CI.
- `ubuntu-latest` pasó a 26.04 y su `pg_restore` rechaza `transaction_timeout`: `ci.yml` queda en `ubuntu-24.04` (PR #48).
- Una prueba que solo lee el texto de un flujo de Actions no detecta un YAML inválido: `weekly.test.ts` solo leía texto y dejó pasar el YAML inválido de #85; el flujo llevó rojo en cada push y nadie lo vio porque CI no ejecuta ese archivo. Corregido con parseo real en `9.fix-1`. Los cierres de fase deben mirar `gh run list` de todos los flujos, no solo de `CI`.

### Fases 14 y 15 (2026-12-05)

- **14.1 staging:** `docs/deploy/guide.md` («Arranque rápido» y «Entorno de pruebas»); sin verificar con Docker ni Caddy reales. Oscar ya lo ejecutó en su servidor de pruebas.
- **14.2 formulario de carrera:** países, ciudades y zonas salen de `zone.tab` (`@mt/shared/geo`); `race_needs_date` bloquea publicar sin fecha. Sin verificar con lector de pantalla.
- **15.1 destacadas:** migración 0046; la lista se ordena en el panel. La auditoría de accesibilidad de la tabla de carreras del panel falla por problemas anteriores (puntos de referencia y enlaces de 20 px).
- **15.2 imágenes:** reglas completas en `docs/plans/15.2-race-media.md` y `docs/done/15.2a.md`, `15.2b.md`, `15.2c.md`. Revisores Opus: 3 rondas en 15.2a (carrera entre publicar y guardar el foco, filtro de afirmaciones en inglés y español), aprobado en 15.2c con tres menores. Sin verificar: Caddy y Docker reales, imagen con `sharp` fuera de CI, lector de pantalla, reproductor real, arrastrar desde el sistema de archivos.
- **15.3 CI:** `checks` en paralelo; la revisión encontró y cerró un hueco (un paquete nuevo con pruebas no se ejecutaría). Cada commit tuvo 9 comprobaciones; desde 18.2 son 12 (`e2e` pasó a 3 fragmentos más el trabajo guarda).
- **Proceso:** un verificador volvió a ejecutar sentencias de esquema en la base `postgres` del servidor local (sin tocar datos); desde entonces el encargo prohíbe ejecutarlas fuera de su base. El servidor de los hilos se reinició una vez y mató a un hilo tras subir su commit; se recuperó por GitHub.

### Fase 16 (2026-12-08): panel de paquetes y extras por carrera

Detalle en `docs/done/16.1a.md`, `16.1b.md`, `16.2.md`, `16.3.md`, `16.4.md` y `16.5.md`. Migración nueva: 0049 (`race_extras`).

Qué comprobar tras desplegar en staging:

- **Migración 0049:** une los extras de paquete de una misma carrera solo por coincidencia exacta de nombre, tipo, cobro, audiencia y descripción (un espacio final distinto no une). Revisa en la carrera, sección "Extras and experiences", y archiva a mano las entradas casi iguales. No hace falta volver a entrar. Los totales de reservas y precios no cambian; un cambio de nombre sí se ve en la vista actual de reservas antiguas (la instantánea no cambia).
- **Stock:** los cuatro stocks "Unused pool" de Polar Circle ya se pueden borrar desde la página de la edición. Prueba también añadir dos stocks seguidos (el tipo se conserva) y una habitación en un hotel nuevo (propone crear "Rooms - <hotel>").
- **Paquetes en venta:** ahora deben seguir cumpliendo la lista de lo que falta (tipo de viajero, habitación y dorsales) para aceptar cambios; solo el stock agotado no bloquea.
- **Textos de tipos de viajero** cambiados en panel y web (en-AU y es-ES): "Runner, race entry included", "Runner, travel only (has own entry)" y "Supporter (not racing)". Confirma el precio de acompañante: se propone a 0 y no se guarda solo.
- **Precios en línea:** publicar sigue siendo una acción aparte; una casilla "Changed elsewhere" pide volver a escribirla.
- **Duplicar:** la copia nace como borrador; sin `pricing.priceVersion.manage` no lleva precios (aviso en pantalla); en la misma edición comparte stock con el original.

Notas de los revisores que no bloquean:

- 16.3: guardar una casilla quita también las marcas "was X, now Y" de otras casillas del formulario; si la recarga tras guardar falla, la casilla muestra el precio anterior (la siguiente edición se rechaza como `stale`); publicar no se bloquea con una marca visible; texto tecleado durante un guardado en curso puede perderse; el cableado real de `InlinePrices` no tiene prueba de componente y el e2e usa una sola pestaña.
- 16.4: las pruebas de concurrencia aceptan cualquier 409, así que no demuestran por sí solas la ausencia de ciclos de bloqueo; con mucha contención una copia podría pasar el límite de 5 s de la transacción (P2028).
- 16.2: sin prueba de carrera para `allotment.create`; un stock con cualquier movimiento no se borra (se pone capacidad 0).
- 16.1b: el POST antiguo de extras de paquete sigue en la API por compatibilidad y puede retirarse.
- Sin verificar en local: e2e de 16.2, 16.4 y 16.5 y copias y restauración (8.6) con los triggers nuevos; manda CI.
- **Flaky e2e:** `templates.spec.ts › template_draft_preview_pdf_publish_and_permission` falló dos veces en CI por un borrador ajeno; arreglo en #139 (`16.fix-1`), sin fusionar hasta que lo revises.

### Fase 17 (2026-12-11): rediseño de la web pública

Detalle en `docs/done/17.1.md` a `17.7.md`. Migraciones nuevas: 0050 (historia de la carrera e itinerario) y 0051 (colecciones). Dependencias nuevas: `@fontsource/archivo-black` y `@fontsource-variable/inter` (OFL 1.1).

Qué hacer y comprobar tras desplegar staging desde `main`:

- **Migraciones 0050 y 0051:** se aplican con el arranque de siempre; sin datos que migrar (todo nace vacío). No hace falta volver a entrar.
- **Fotos reales:** el diseño depende de ellas. Sube la imagen principal y la galería de cada carrera en el panel (15.2). Sin foto todo sale con arte de marca (color y forma), digno pero sin el impacto de la maqueta. Mira la portada con 1 y con 3 carreras destacadas, con y sin foto.
- **"Race story" en cada carrera** (panel, carrera): color de acento, hasta 4 cifras del reto y "know before you go"; y el **itinerario día a día en cada edición**. Si no los rellenas, esas secciones no se muestran (no hay textos de ejemplo). Los textos no pueden decir "official", acreditación ni "guaranteed".
- **Colecciones:** crea las reales en el panel (sección "Collections" de Races) y asigna carreras; la pertenencia se edita desde la colección, no desde la carrera. "Leaving soon" es automática (ediciones con fecha confirmada que empiezan en 90 días) y no se gestiona.
- **Destacadas:** elige las carreras destacadas de la portada (hasta 6, máximo 5 diapositivas); sin ninguna, la portada usa las próximas.
- **Precio "desde":** compara el "From $X per person" de cada tarjeta de paquete con el constructor (ocupación y tipo de viajero indicados en la tarjeta). Si un paquete no muestra precio es que no tiene versión de precios en vigor, no está abierto o no hay configuración reservable.
- **Textos nuevos de la web:** lee la portada ("A travel agency that thinks like a runner" y sus cuatro compromisos, los cuatro pasos), la cabecera y el pie, y la página de carrera, en inglés australiano y es-ES donde exista la clave. Revisa también móvil (320 px) y escritorio de listado, constructor, FAQ y acceso.
- **Panel:** el botón principal es ahora una píldora oscura en toda la web, también en el panel (se deshace en `globals.css`).

Notas de los revisores y de los hilos que no bloquean:

- **17.4 (ISR):** un early bird que acaba a medianoche puede verse una vez en una página generada a las 23:59, para la primera visita tras un rato sin tráfico; el constructor muestra el precio real. Cambios de extras u opciones sin purga tardan hasta 60 s. La cifra "desde" es la de un grupo mínimo en habitaciones iguales: puede ser mayor que la de una reserva mixta más barata, nunca menor que algo reservable. Límite de 60 lecturas por minuto y visitante en `GET /catalogue/races/:slug` (no cuenta el ISR).
- **17.5:** la portada lee hasta 12 carreras por regeneración y calcula el precio "desde" de cada una (cada cálculo es una lectura al motor). Los navegadores anteriores a Chrome 105, Safari 15.4 o Firefox 121 giran la cabecera pero no pueden pausarla ni elegir diapositiva. Una carrera cuyo detalle no se puede leer se muestra sin estado.
- **17.2:** el itinerario es por edición, no por paquete (un paquete con días extra necesitaría su propio itinerario: tarea futura).
- **17.3:** la pertenencia a colecciones se edita desde la colección. Sin purga del listado al cambiarla más allá de la etiqueta `race-collections` (60 s).
- **17.6:** los extras de la página no llevan precio (la API pública no lo da) y solo salen los de la edición vigente; sin cambiar la API, depósito y extras se leen con una llamada por paquete (caché de 60 s).
- **17.7:** todas las fichas del listado se muestran como `open` (la lista no dice qué carreras tienen paquetes abiertos). Quedan `.link-block` sueltos (13 usos) y `.btn` en botones de formulario y de componentes de cliente, a propósito para no cambiar el JavaScript de cliente.
- **Sin verificar en local:** e2e y axe de 17.1, 17.2, 17.3, 17.5, 17.6 y 17.7 (manda CI); el aspecto con foto real; lector de pantalla y Lighthouse sobre el sitio desplegado; copia y restauración (8.6) con las tablas nuevas (`backup.test.ts` necesita superusuario).
- ~~**Seguimiento (tiempo del e2e):** el trabajo `e2e` de CI tardó 9 min 29 s sobre un límite de 10 min de su paso en #148.~~ **Resuelto por 18.2** (#152): `e2e` en 3 fragmentos de unos 5 a 6 min.

### Fase 18 (2026-12-12): documentación de la API (OpenAPI y Swagger UI)

Tareas 18.1 (#151), 18.fix-1 (#153) y 18.2 (#152, partir el e2e de CI en fragmentos). Detalle en `docs/done/18.*.md`.

1. **Dónde están las páginas:** `/docs/api` (pública, con el documento en una ruta hermana) y `/admin/api-docs` dentro del panel (documento completo, 422 operaciones; requiere sesión de personal con `platform.system.read`). Ambas usan Swagger UI servida desde nuestro origen, sin cambiar la CSP.
2. **Decide si enciendes `docs.public_api` en producción.** Está encendido fuera de producción y apagado en producción; el código nunca lo pisa. Enciéndelo en el panel (flags) solo si quieres que cualquiera vea la documentación pública; el enlace "API" del pie solo aparece con el flag encendido.
3. **Revisa la lista blanca `PUBLIC_DOC_ROUTES`** (`apps/api/src/platform/api-docs/classification.ts`): decide qué rutas se publican. Toda ruta `@Public` está clasificada y una prueba impide que salgan rutas de cliente o de administración, pero tú decides si algo público no debería documentarse. `POST /pricing/quotes` y `POST /booking-requests` están fuera.
4. **Límites:** las respuestas de éxito no están detalladas (no hay esquemas de respuesta; solo entradas y errores); por eso tampoco se genera aún un cliente tipado. Fallos de accesibilidad propios de Swagger UI que no se pueden arreglar desde fuera: un segundo landmark `main`, tablas de parámetros sin celdas de cabecera, un id duplicado (`..._requests_select`) y `aria-controls` de etiquetas plegadas que apuntan a nada. Sin lector de pantalla real ni navegadores distintos de Chrome.
5. **Notas de los revisores que no bloquean:** (a) hay un único documento público para todas las claves de API, sea cual sea su alcance (una clave solo ve en él lo que puede llamar, pero el documento no se recorta por alcance); (b) los informes JSON de e2e se suben como artefactos de CI y son públicos 3 días en un repositorio público; (c) la guarda `e2e` no fija un total esperado de pruebas: detecta una prueba de la lista que no corre, no una prueba quitada de la lista y de los fragmentos a la vez.
6. **Dependencias nuevas:** `swagger-ui-dist` (Apache-2.0) y `@seriousme/openapi-schema-validator` (MIT, solo desarrollo). Su `@scarf/scarf` nunca ejecuta su script de instalación.
7. **CI:** 12 check-runs por commit; ver `docs/decisions.md` (2026-12-12). Si quieres protección de ramas, exige `checks`, `e2e` y `compose-smoke`.
