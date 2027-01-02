# Fase 22: segunda tanda de arreglos antes de publicar

**Objetivo:** corregir la segunda lista de fallos: cambio de fechas con reservas vivas, estados de pago atascados, permisos de contenido, entrada del personal, palabras de acreditación, sesión y bajas, exportación de datos, plazos y una prueba de navegador intermitente.

**Reglas de la fase:** las de `docs/autonomous.md` y `.claude/rules/`. Sin modo real, claves reales, cuentas externas ni correos a personas. Nada probado contra Stripe real.

| # | Tarea | PR | Riesgo | Depende de | Estado |
|---|---|---|---|---|---|
| 22.1 | Cambiar las fechas de un paquete con reservas vivas se rechaza; moverlas es una acción explícita (migración 0055). | #195 | Alto | — | Hecha |
| 22.2 | Los estados de pago que se atascan tienen una salida que el personal ve. | #197 | Alto | — | Hecha con pendientes (cuarta ronda «aprobar»; migración 0070) |
| 22.3 | El permiso de borradores no cambia ni borra lo publicado (migración 0057). | #199 | Alto | — | Hecha |
| 22.4 | Conocer el correo de alguien del personal no basta para dejarle fuera (migración 0058). | #201 | Alto | — | Hecha |
| 22.5 | Ningún texto público afirma "oficial", "acreditado" o "entrada garantizada" sin el dato activado (migración 0059). | #198 | Medio | — | Hecha |
| 22.6 | Cierre de sesión, baja de avisos, política en direcciones con punto y textos. | #196 | Medio | — | Hecha |
| 22.7 | La exportación de datos marca las filas reemplazadas; texto de la baja en los correos. | #200 | Medio | — | Hecha |
| 22.8 | Plazos nunca después de la salida, traslados, digest de cancelación y auditoría de entradas (migración 0060). | #203 | Alto | 22.1, 22.4 | Hecha |
| 22.9 | La tarjeta "New race" del panel decide una sola vez si está abierta (prueba de navegador fiable). | #202 | Medio | — | Hecha |
| 22.close | Cierre de fase 22 y documentos de cierre. | #204 | Bajo | todas las hechas | Hecha |

## Criterios de aceptación

Recogidos de las constancias `docs/done/22.N.md`; cómo se comprobó cada uno está allí. Las de la 22.2 están en `docs/done/22.2.md` (plan `docs/plans/22.2-stuck-payment-states.md`).

### 22.1 (plan `docs/plans/22.1-move-package-dates.md`)
1. Cambiar fechas con reservas vivas se rechaza y dice cuántas son; el depósito se puede cambiar sin alterar la reserva.
2. Mover deja una instantánea nueva por reserva, auditoría, tarea, idempotencia y permiso con step-up; un bloqueo no cambia nada.
3. Todo sigue la fecha nueva: penalizaciones, saldo, recordatorios, enlaces, documentos, habitaciones y traslados.
4. Los cambios de una reserva usan las condiciones de su venta.
5. Mover no envía correos; la tarea dice que hay que avisar.
6. Correcto con operaciones a la vez.
7. El panel lo permite sin calcular ningún precio.

### 22.3 (plan `docs/plans/22.3-content-publish-permission.md`)
1. Con solo el permiso de borradores no se cambia, retira, borra, mueve ni programa nada publicado.
2. Un cambio a algo publicado queda pendiente hasta que alguien con permiso de publicar lo publica.
3. En las páginas legales: permiso más código, auditoría, vuelta a pendiente con tarea y la versión revisada sigue publicada.
4. Cubre todos los tipos de contenido publicado y las imágenes que usan.
5. Tabla de rutas, permisos y personas comprobada.
6. El panel muestra los botones según lo que permite la API.

### 22.4 (plan `docs/plans/22.4-sign-in-lockout.md`)
1. Un tercero no deja fuera a la persona, que entra desde otra conexión.
2. Adivinar la contraseña sigue acotado.
3. El origen se determina según el proxy de confianza.
4. Los demás contadores por persona, revisados.
5. Contraseña buena, mala y cuenta inexistente no se distinguen.
6. `staff:reset` es la salida y está en la guía.
7. Sesiones, CSRF, step-up y claves de API sin cambios.
8. Las pruebas fallaban antes del arreglo; con carga, sin errores 500.

### 22.5 (plan `docs/plans/22.5-catalogue-claims.md`)
1. Una sola regla, al escribir, publicar y servir, en todos los campos públicos.
2. Informe y tarea del personal para lo ya guardado y al apagar el dato de una carrera.
3. Lo vendido conserva el nombre mostrado; los textos legales no se alteran.
4. El panel dice el campo y la palabra.

### 22.6 (plan `docs/plans/22.6-web-session-and-header-faults.md`)
1. Cerrar sesión comprueba la respuesta; si falla avisa y no cambia nada.
2. Abrir el enlace de baja no envía nada: hace falta pulsar un botón, accesible con teclado.
3. La política de seguridad cubre las direcciones con punto.
4. Textos corregidos y en paridad entre idiomas.
5. Comportamiento cubierto en Playwright, sin dependencias nuevas.
6. Todo por la capa de traducción.

### 22.7 (plan `docs/plans/22.7-export-labels-unsubscribe-wording.md`)
1. La exportación marca cada fila versionada como vigente o reemplazada, sin quitar filas.
2. La prueba de convención detecta más lectores de filas versionadas.
3. El pie de marketing y el borrador de privacidad no prometen baja en un clic.

### 22.8 (plan `docs/plans/22.8-deadlines-moves-digest-audit.md`)
1. Ningún plazo de una venta queda después de la salida.
2. Un traslado pregunta ante cualquier empeoramiento para el cliente.
3. Un presupuesto de cancelación caduca si la edición se vuelve a cancelar.
4. La auditoría resume un ataque sin ocultar una contraseña filtrada.

### 22.9 (plan `docs/plans/22.9-race-form-e2e-reliability.md`)
1. La causa del fallo intermitente, encontrada y arreglada en el producto.
2. Una prueba que falla sin el arreglo; sin reintentos ni plazos nuevos.

## Revisión de Oscar

Los pasos y las decisiones pendientes están en `docs/FINAL-REVIEW.md`, "Prioridad al cerrar la fase 22".
