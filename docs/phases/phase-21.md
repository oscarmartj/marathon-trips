# Fase 21: seis arreglos antes de publicar

**Objetivo:** corregir seis fallos: imágenes de Docker con archivos de entorno dentro, correo real y buzón de staging, listas de habitaciones y traslados tras un cambio, ediciones canceladas o terminadas que seguían vendiéndose, redirecciones del panel sobre páginas de la aplicación y el barrido de disputas de Stripe.

**Reglas de la fase:** las de `docs/autonomous.md` y `.claude/rules/`. Sin modo real, claves reales, cuentas externas ni correos a personas. Nada probado contra Stripe real.

| # | Tarea | PR | Riesgo | Depende de | Estado |
|---|---|---|---|---|---|
| 21.1 | Los archivos de entorno con secretos no entran en las imágenes de Docker. | #188 | Medio | — | Hecha |
| 21.2 | SMTP con autenticación y TLS, y buzón en staging. | #189 | Medio | — | Hecha |
| 21.3 | Las listas de habitaciones y traslados cuentan solo las filas vigentes. | #191 | Medio | — | Hecha |
| 21.4 | Una edición cancelada o terminada deja de venderse (migración 0054). | #192 | Alto | — | Hecha |
| 21.5 | Una redirección del panel nunca ocupa una página de la aplicación. | #193 | Alto | — | Hecha |
| 21.6 | El barrido diario de disputas aplica lo que lee en Stripe. | #190 | Alto | — | Hecha |
| 21.close | Cierre de fase 21 y documentos de cierre. | #194 | Bajo | todas | Hecha |

## Criterios de aceptación

Recogidos de las constancias `docs/done/21.N.md`; cómo se comprobó cada uno está allí.

### 21.1 (plan `docs/plans/21.1-dockerignore-env-files.md`)
1. Los archivos de entorno quedan fuera de las imágenes y los de ejemplo dentro.
2. Volcados, claves, `.git` e informes quedan fuera, sin excluir nada necesario.
3. La comprobación de despliegue falla si entra un secreto.
4. El Dockerfile no cambia.
5. La guía explica cómo reconstruir, borrar y rotar.
6. `compose-smoke` en verde en CI.

### 21.2 (plan `docs/plans/21.2-smtp-delivery.md`)
1. Variables SMTP validadas al arrancar; fuera de desarrollo, `live` exige host, usuario, contraseña y cifrado; la contraseña no sale en errores ni registros.
2. STARTTLS obligatorio sin vuelta a texto claro y certificado siempre verificado.
3. La guarda de destinatarios no cambia.
4. Con un servidor falso estricto: entrega, contraseña mala anotada, sin STARTTLS rechazado y modo plano.
5. El buzón de staging no tiene puertos ni ruta pública; producción no tiene buzón y toma las variables del entorno.
6. Ejemplos de entorno y guía actualizados.
7. Ningún correo real y ninguna dependencia nueva.

### 21.3 (plan `docs/plans/21.3-lists-current-rooms.md`)
1. Tras uno o dos cambios, las listas coinciden con la vista actual de la reserva.
2. Canceladas, filas retiradas y reservas sin cambios, correctas; el CSV coincide.
3. Ningún lector de filas versionadas cuenta las reemplazadas sin declararlo.
4. La prueba de plaza retirada usa un cambio real.
5. Solo lectura: no cambia cómo se guardan los cambios ni los estados.

### 21.4 (plan `docs/plans/21.4-cancelled-edition-not-sellable.md`)
1. Toda entrada de venta de una edición cancelada o terminada se rechaza con un código estable.
2. La regla vive en un solo sitio, también para entradas futuras.
3. Las reservas existentes no cambian solas y ninguna pierde dinero sin que lo decida una persona.
4. Cancelar abre una tarea con las reservas vivas.
5. No se inventa una forma de reabrir.
6. Correcto con operaciones a la vez.
7. La máquina de estados y las plazas se respetan.

### 21.5 (plan `docs/plans/21.5-redirects-never-take-app-pages.md`)
1. Una sola regla: ninguna ruta real puede ser origen.
2. La API rechaza crear y actualizar; la web no aplica filas antiguas; sin migración.
3. Las páginas con secreto nunca se redirigen; un destino externo no recibe la consulta ni el fragmento del visitante.
4. Un destino externo pide step-up y queda auditado.
5. Destinos validados.
6. Todo comprobado con alguien que solo tiene el permiso de redirecciones.
7. Textos en `en-AU.admin.json`.

### 21.6 (plan `docs/plans/21.6-stripe-dispute-sweep.md`)
1. Una disputa conocida cuyo cierre no llegó se aplica igual que por webhook.
2. Disputa ganada y apertura perdida: límite escrito (el adaptador de Stripe no lista disputas).
3. Nada se apunta dos veces.
4. Solo pagos de la cuenta, y nunca en silencio.
5. El simulador no cambia.
6. Los fallos de la pasarela se reintentan o abren una tarea.

## Revisión de Oscar

Los pasos y las decisiones pendientes están en `docs/FINAL-REVIEW.md`, "Prioridad al cerrar la fase 21".
