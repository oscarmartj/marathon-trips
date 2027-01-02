# Modo autónomo

Cómo se construye el proyecto sin que Oscar esté pendiente: un coordinador reparte tareas a hilos que trabajan en paralelo en la nube, cada hilo comprueba y fusiona su propio trabajo, y lo que necesita a Oscar se apunta y no detiene nada.

Este documento manda sobre `CLAUDE.md` y `docs/orchestration.md` cuando se trabaja dentro de un proyecto de Claude Code (Projects). Fuera de un proyecto, siguen valiendo las reglas de siempre.

## Qué cambia respecto al modo manual

| Modo manual | Modo autónomo |
|---|---|
| Oscar aprueba cada plan | Un subagente revisor independiente critica el plan antes de escribir código |
| Oscar revisa y fusiona | El hilo fusiona su PR cuando CI, el verificador y el revisor dan el visto bueno |
| Una tarea cada vez | Hasta tres hilos a la vez, según la tabla de dependencias |
| "Revisión de Oscar" al cerrar cada fase | Se acumula en `docs/FINAL-REVIEW.md` y no bloquea |
| Preguntar cuando falta algo | Opción conservadora y reversible, anotada; lo imposible va a `docs/BLOCKED.md` |

## Lo que no cambia nunca

- No se despliega nada. No se crean cuentas en servicios externos. No se usan claves reales ni se activa el modo real de ninguna pasarela.
- No se suben secretos al repositorio. Las claves de sandbox solo llegan por variables de entorno que pone Oscar.
- No se envían correos ni mensajes a personas reales: el correo va siempre a un buzón de desarrollo.
- No se contratan servicios de pago ni se descargan fotos.
- Si una prueba falla, se arregla el código. No se debilita, se salta ni se borra una prueba para fusionar, y no se toca la configuración de CI para que pase.
- No se hace `push --force` sobre `main` ni se reescribe su historial.
- Las reglas de `.claude/rules/` (dinero, precios, web) se cumplen siempre.

## El coordinador

El coordinador es la conversación del proyecto. No escribe código: reparte y vigila.

1. Lleva la cuenta de las tareas hechas con lo que devuelven los hilos y guárdala en la memoria del proyecto. La fuente de verdad es el repositorio: una tarea está hecha cuando existe `docs/done/N.M.md` en `main`. Si dudas, pide a un hilo que lo compruebe.
2. Arranca, sin pedir confirmación, las tareas cuyas dependencias están todas hechas (tabla de abajo). Como máximo **tres hilos a la vez** y como máximo **dos de riesgo alto o arquitectura**.
3. Un hilo por tarea. El encargo incluye: número de tarea, archivo de fase, modelo y esfuerzo que tocan, y "sigue `docs/autonomous.md`".
4. Modelo por riesgo: **bajo y medio, Sonnet con esfuerzo medio; alto y arquitectura, Opus con esfuerzo alto.** Donde el archivo de fase dice `opusplan`, léelo así.
5. Cuando todas las tareas de una fase están hechas, arranca un hilo de **cierre de fase** (más abajo). No esperes a que termine para seguir con tareas de la fase siguiente cuyas dependencias ya estén hechas.
6. Si un hilo devuelve "bloqueada" o "no aprobar" tras tres rondas de revisión, no lo reintentes igual: arranca un hilo nuevo con Opus y esfuerzo alto que lea el PR y el informe del revisor y lo resuelva. Si falla otra vez, se anota en `docs/BLOCKED.md` y se sigue con lo que no dependa de ello.
7. Escribe en la conversación solo al cerrar una fase, cuando algo queda bloqueado de verdad o al terminar. Mensajes de cinco líneas como máximo.
8. Guarda en la memoria del proyecto las correcciones que valgan para los hilos siguientes.

## Un hilo: de la tarea al merge

1. **Lee lo justo.** `docs/autonomous.md`, la fila de tu tarea y los criterios de aceptación en `docs/phases/phase-N.md`, las secciones de referencia que cita la fase y los `docs/done/*.md` de tus dependencias. Si lo que necesitas de una dependencia no está en `main`, dilo en una línea y termina: no lo construyas tú.
2. **Rama.** `task/N.M-descripcion-corta` desde `main`. Un PR por tarea, titulado `N.M: <summary>` en inglés.
3. **Servicios.** PostgreSQL y Redis no arrancan solos: `service postgresql start`, `service redis-server start`, o `docker compose up -d` según la sección "Comandos" de `CLAUDE.md`.
4. **Plan** (riesgo medio, alto y arquitectura). Escríbelo en `docs/plans/N.M-descripcion.md` antes de tocar código: diseño, casos de fallo, pruebas que escribirás primero y lo que no vas a hacer. Las preguntas que le harías a Oscar se convierten en supuestos, escritos en el plan. En riesgo alto y arquitectura, pásalo por el revisor (abajo) y corrige antes de implementar.
5. **Implementa** en commits pequeños. **Haz `push` después de cada commit**: el entorno de un hilo puede reiniciarse y lo que no está subido se pierde. En riesgo alto, las pruebas de los casos de fallo van antes que la implementación.
6. **Comprueba.** Lanza el verificador. En riesgo alto, lanza después el revisor con el número de tarea, el plan y el rango de commits. Corrige todo lo que marque como grave y repite. Tres rondas como máximo.
7. **Deja constancia.** Crea `docs/done/N.M.md` con la plantilla de `docs/done/README.md`. No edites `docs/STATE.md`, `docs/BLOCKED.md`, `docs/FINAL-REVIEW.md` ni `docs/decisions.md`: eso lo hace el cierre de fase, para que los hilos en paralelo no choquen.
8. **Fusiona.** Abre el PR, trae `main` a tu rama si ha avanzado, espera a CI y fusiona con squash solo si se cumple todo esto:
   - CI en verde sobre el último commit (antes de la tarea 0.2 no hay CI: valen las comprobaciones locales). Desde 18.2 cada commit tiene **12 check-runs**: `static`, `test-api (1/4)` a `(4/4)`, `test-web`, `checks`, `e2e-shard (1/3)` a `(3/3)`, `e2e` y `compose-smoke`. `checks`, `e2e` y `compose-smoke` deben estar en `success` por nombre y ninguno en failure, cancelled o timed_out.
   - El verificador no informa de fallos.
   - En riesgo alto, el último veredicto del revisor es "aprobar".
   - `docs/done/N.M.md` existe y dice cómo se comprobó cada criterio.
9. **Informa** al coordinador en ocho líneas como máximo: qué se fusionó, qué quedó sin verificar, qué decidiste sin Oscar y qué queda bloqueado.

Si no puedes cumplir las condiciones de fusión, no fusiones: deja el PR abierto, escribe en él qué falta y devuelve "bloqueada".

### Verificador y revisor en la nube

Los subagentes de `.claude/agents/` no se cargan en los hilos de un proyecto. Se usan así:

- **Verificador:** lanza un subagente genérico con el modelo Haiku y dile que lea `.claude/agents/verifier.md` y lo siga al pie de la letra.
- **Revisor:** lanza un subagente genérico con el modelo Opus y dile que lea `.claude/agents/reviewer.md` y lo siga. No le resumas tu trabajo ni le digas que está bien: dale solo el número de tarea, la ruta del plan y el rango de commits.

Si los subagentes `verifier` y `reviewer` sí aparecen disponibles, úsalos directamente.

### Si las pruebas de extremo a extremo no corren en el entorno

Puede que el navegador de pruebas no se pueda descargar en el entorno del hilo. En ese caso se ejecutan en CI: sube los cambios, espera el resultado y trabaja con él. No las marques como pasadas sin haberlas visto pasar.

## Cuando falta algo

Nunca te quedes esperando a Oscar. Según el caso:

- **Falta una decisión.** Elige la opción más conservadora y fácil de deshacer, y anótala en "Decisiones tomadas sin Oscar" de tu `docs/done/N.M.md`. Decisiones ya previstas:
  - Nombre de marca: "Tabiso Run" (decisión de Oscar, 2026-11-29; antes "Marathon Trips"), en el archivo único de marca.
  - Solo tarjeta o también transferencia: se construyen las dos, cada una con su interruptor.
  - Orquestador de pagos o adaptadores propios: lo decide el plan de la tarea 3.1 con la investigación de 0.7; a igualdad, adaptadores propios tras la interfaz `PaymentProvider`.
  - Alojamiento: la tarea 8.7 documenta la opción que recomiende la investigación.
- **Falta una clave de sandbox o una cuenta externa.** Constrúyelo contra el simulador, detrás de la interfaz. Anótalo en "Bloqueado por algo externo". Un adaptador de pagos que no se ha probado contra el sandbox real del proveedor se queda en `experimental` y no puede pasar a modo real.
- **Un criterio pide que Oscar pruebe algo a mano.** Automatiza lo que se pueda como prueba y anota el resto en "Para la revisión de Oscar".
- **Hace falta una dependencia nueva.** Añádela si está mantenida, es gratuita y tiene licencia permisiva, y anótala con su motivo en el PR y en `docs/done/N.M.md`.

## Cierre de fase

Un hilo con Sonnet, que solo toca documentación y abre su propio PR:

1. Ejecuta la batería completa sobre `main`.
2. Repasa cada criterio de aceptación de la fase: pasa con prueba automática, queda para Oscar o no se cumple.
3. Por cada criterio que no se cumple, devuelve al coordinador una tarea de corrección concreta (`N.fix-1`, `N.fix-2`…). La fase no se da por cerrada hasta que estén fusionadas.
4. Reúne los `docs/done/N.*.md` de la fase y actualiza `docs/STATE.md` (cinco líneas por fase), `docs/BLOCKED.md`, `docs/FINAL-REVIEW.md` (incluida la sección "Revisión de Oscar" del archivo de fase) y `docs/decisions.md`.
5. Si lo aprendido cambia las dependencias de fases posteriores, corrige la tabla de este documento.

Al cerrar la fase 5, el producto debe poder vender un viaje de principio a fin en modo de pruebas. Al cerrar la última fase, el hilo de cierre ejecuta todo de nuevo y deja `docs/FINAL-REVIEW.md` ordenado por importancia.

## Para que el trabajo en paralelo no choque

- Divide el esquema de Prisma en varios archivos, uno por módulo, desde la tarea 0.2.
- Nunca edites una migración ya fusionada. Si `main` trae una migración nueva mientras trabajas, trae `main` a tu rama y regenera la tuya encima.
- Tras traer `main`, vuelve a instalar dependencias y a ejecutar las pruebas de tu área antes de fusionar.
- No toques módulos que no son de tu tarea. Si necesitas un cambio en uno, que sea mínimo y dilo en el PR.
- CI debe cancelar las ejecuciones antiguas de un mismo PR y no ejecutar lo que el cambio no toca: los minutos gratuitos de GitHub Actions en repositorios privados son limitados.

## Tabla de dependencias

Una tarea puede empezar cuando todas las de "Depende de" están hechas. La tarea 0.1 revisa esta tabla y la corrige en su PR si el plan de arquitectura lo pide.

| Tarea | Depende de | Riesgo |
|---|---|---|
| 0.1 | — | Arquitectura |
| 0.7 | — | Bajo |
| 0.2 | 0.1 | Bajo |
| 0.3 | 0.2, 0.4 | Alto |
| 0.4 | 0.2 | Medio |
| 0.6 | 0.2 | Bajo |
| 0.5 | 0.3, 0.6 | Medio |
| 1.1 | 0.3, 0.4 | Medio |
| 1.2 | 1.1, 0.5 | Medio |
| 1.3 | 1.1, 0.6 | Bajo |
| 1.4 | 1.3 | Bajo |
| 1.5 | 1.1 | Bajo |
| 2.1 | 1.1 | Alto |
| 2.2 | 2.1 | Alto |
| 2.3 | 2.1, 1.3 | Medio |
| 2.4 | 2.2 | Alto |
| 2.5 | 2.4, 2.3, 0.5 | Medio |
| 2.6 | 2.4 | Bajo |
| 3.1 | 2.4, 0.7 | Arquitectura · parcial: interfaz `PaymentProvider`, estados de adaptador y plan de pagos contra el simulador; sin libro contable real; el resto pasa a 3.3, 3.4 y 4.x |
| 3.2 | 3.1 | Alto · parcial: lo que 3.1 no absorbió (reparto de cobros, cobertura, caducidad de aprobaciones con gancho `expire`, enlaces de pago y recordatorios); el plan de depósito y saldo, la idempotencia y el registro de cobros del simulador ya están en 3.1; sin libro contable real; el resto pasa a 3.3, 3.4 y 4.x |
| 3.6 | 3.2 | Alto |
| 3.3 | 3.2, 3.6 | Alto |
| 3.4 | 3.2 | Medio |
| 3.5 | 3.2, 3.6, 2.3 | Medio · parcial: checkout y condiciones completos, cobrando solo contra el simulador; el resto pasa a 3.3, 3.4 y 4.x |
| 4.1 | 3.3 | Alto |
| 4.2 | 4.1 | Alto |
| 4.3 | 4.1, 3.6 | Alto |
| 4.4 | 4.1, 3.6 | Alto |
| 4.5 | 4.1 | Alto |
| 4.6 | 4.5 | Alto |
| 5.1 | 3.5, 5.4 | Alto · parcial: área del cliente completa, pagos contra el simulador; sin recibos (4.6); el resto (recibos) pasa a 4.6 y 4.x |
| 5.2 | 5.1 | Medio |
| 5.3 | 1.3, 0.4 | Medio |
| 5.4 | 2.5 | Bajo |
| 5.5 | 5.1 | Alto |
| 5.6 | 5.1, 2.5 | Bajo |
| 5.7 | 5.1, 5.2, 5.3, 5.4, 5.5, 5.6 | Medio · parcial: ensayo completo pagando contra el simulador; el resto pasa a 3.3, 3.4, 4.x, 6.2, 6.4 y 6.6 |
| 6.1 | 1.2 | Medio |
| 6.2 | 6.1, 4.6 | Alto |
| 6.3 | 5.1 | Alto · parcial: cambio con instantánea nueva y diferencia calculada por la API; cobro de la diferencia contra el simulador, sin reembolsos; el resto (reembolsos y penalización) pasa a 4.5 y 6.4 |
| 6.4 | 4.5 | Alto |
| 6.5 | 2.6 | Medio |
| 6.6 | 6.2, 6.4 | Medio |
| 7.1 | 5.2 | Bajo |
| 7.2 | 5.2 | Medio |
| 7.3 | 1.2, 0.4, 3.2, 6.1 | Bajo |
| 7.4 | 2.5, 5.4 | Alto |
| 7.5 | 1.2 | Medio |
| 7.6 | 2.5 | Bajo |
| 7.7 | 2.5, 3.5 | Medio |
| 8.1 | 1.3 | Bajo |
| 8.2 | 8.1, 5.7 | Medio |
| 8.3 | 5.7 | Bajo |
| 8.4 | 0.3, 0.4 | Alto |
| 8.6 | 0.4 | Medio |
| 8.7 | 0.7 | Bajo |
| 8.5 | fase 0 cerrada, fase 1 cerrada, fase 2 cerrada, fase 3 cerrada, fase 4 cerrada, fase 5 cerrada, fase 6 cerrada, fase 7 cerrada, 8.1, 8.2, 8.3, 8.4, 8.6, 8.7 | Alto |
| 9.1 | fase 4 cerrada, 8.5 | Alto |
| 9.2 | 9.1 | Alto |
| 9.3 | 9.2 | Alto |
| 9.4 | 9.1 | Bajo |
| 10.1 | — | Bajo |
| 10.2 | 7.4 | Medio |
| 10.3 | 0.3, 5.1 | Alto |
| 10.4 | 3.5, 5.1 | Alto |
| 10.5 | 8.2 | Medio |
| 11.0 | fase 10 cerrada | Bajo |
| 11.1 | 11.0 | Bajo |
| 11.2 | 11.0 | Medio |
| 11.3 | 11.0 | Medio |
| 11.4 | 11.0 | Medio |
| 11.5 | 11.0 | Medio |
| 11.close | 11.1, 11.2, 11.3, 11.4, 11.5 | Bajo |
| 12.0 | fase 11 cerrada | Bajo |
| 12.1 | 12.0 | Alto |
| 12.2 | 12.0 | Alto |
| 12.3 | 12.0 | Alto |
| 12.4 | 12.0 | Bajo |
| 12.5 | 12.3 | Bajo |
| 12.6 | 12.5 | Bajo |
| 12.7 | 12.6 | Medio |
| 12.8 | 12.7 | Bajo |
| 12.close | 12.1, 12.2, 12.3, 12.4 | Bajo |
| 13.1a | 12.8 | Alto |
| 13.1b | 13.1a | Alto |
| 13.1c | 13.1a | Alto · bloqueada: sin API documentada de alta de endpoint de webhook; necesita su propio plan revisado |
| 14.1 | fase 13 cerrada | Medio |
| 14.2 | 14.1 | Medio |
| 15.1 | 14.2 | Medio |
| 15.2a | 15.1 | Alto |
| 15.2b | 15.2a | Medio |
| 15.2c | 15.2a | Alto |
| 15.3 | 15.2c | Medio |
| 16.1a | 15.3 | Arquitectura |
| 16.1b | 16.1a | Medio |
| 16.2 | 15.3 | Medio |
| 16.3 | 16.1b, 16.2 | Alto |
| 16.4 | 16.1a | Medio |
| 16.5 | 15.3 | Bajo |
| 17.1 | 16.3 | Medio |
| 17.2 | 16.3 | Medio |
| 17.3 | 16.3 | Medio |
| 17.4 | 16.3 | Alto |
| 17.5 | 17.1, 17.3 | Medio |
| 17.6 | 17.1, 17.2, 17.4 | Medio |
| 17.7 | 17.1 | Medio |
| 18.1 | 17.6 | Alto |
| 18.2 | 17.6 | Medio |
| 19.1 | 18.1 | Medio |
| 19.2 | 18.1 | Medio |
| 19.3 | 19.1 | Alto |
| 19.4 | 18.1 | Alto |
| 19.5 | 19.1 | Alto |
| 19.6 | 19.1 | Alto |
| 19.7 | 19.1 | Alto |
| 19.8 | 19.1, 19.5 | Medio |
| 19.9 | 19.5, 19.6 | Alto |
| 20.1 | — | Arquitectura |
| 20.2 | — | Alto |
| 20.3 | 20.1, 20.2 | Alto |
| 20.4 | 20.3 | Alto |
| 21.1 | — | Medio |
| 21.2 | — | Medio |
| 21.3 | — | Medio |
| 21.4 | — | Alto |
| 21.5 | — | Alto |
| 21.6 | — | Alto |
| 22.1 | — | Alto |
| 22.2 | — | Alto |
| 22.3 | — | Alto |
| 22.4 | — | Alto |
| 22.5 | — | Medio |
| 22.6 | — | Medio |
| 22.7 | — | Medio |
| 22.8 | 22.1, 22.4 | Alto |
| 22.9 | — | Medio |
| 23.1 | — | Medio |
| 23.2 | 22.2 | Alto · bloqueada: espera el visto bueno y el orden de Oscar |
| 23.3 | — | Medio |
| 23.4 | — | Medio |
| 23.5 | — | Medio |
| 23.6 | — | Medio |
| 23.7 | — | Medio |
| 23.8 | 22.2 | Alto · bloqueada: espera el visto bueno y el orden de Oscar |
| 23.9 | 22.2 | Alto · bloqueada: espera el visto bueno y el orden de Oscar |
| 23.10 | — | Alto |

**Fase N cerrada** significa: todas las tareas de la fase N tienen su `docs/done/N.M.md` en `main` y el PR del hilo de cierre de esa fase está fusionado.

**Dinero: aparcado hasta el 2026-11-19, ya retomado** (decisión de Oscar de 2026-11-12, levantada el 2026-11-19; sección "Aparcado: dinero" de `docs/plans/phase-0-architecture.md`). Se han quitado las etiquetas "aparcada" de 3.3, 3.4, 4.1 a 4.6, 6.2, 6.4, 6.6 y 9.1 a 9.4: vuelven a arrancarse según la tabla, cuentan para "fase N cerrada" y sus tareas siguen los requisitos vinculantes P1–P12 y los 8 hallazgos de esa sección. Una tarea **parcial** (3.1, 3.2, 3.5, 5.1, 5.7, 6.3) hizo solo lo que dice su fila, contra el simulador, y contó como hecha al fusionarse esa parte; **lo que le faltaba pertenece ahora a 3.3, 3.4, 4.x, 6.2, 6.4 y 6.6** (cada fila indica a cuál). Lo que **no cambia** (ver "Lo que no cambia nunca"): sin modo real de ninguna pasarela, sin claves reales y sin cuentas externas. Un adaptador de pasarela no probado contra un sandbox real se queda en `experimental` y no puede pasar a modo real; ese sandbox lo tiene que aportar Oscar y está anotado en `docs/BLOCKED.md`. Ninguna tarea depende de otra que siga sin poder arrancarse (lo comprueba `scripts/check-dependency-table.mjs`).

Las filas 9.1 a 9.4 siguen la numeración de `docs/phases/phase-9.md`. Si se eligió el orquestador, solo existen 9.1 y 9.2; si se eligieron adaptadores propios, existen las cuatro. Se eligieron adaptadores propios (`docs/decisions.md`, 2026-11-12): existen las cuatro.

La fase 9 va la última. Sin sandbox de cada proveedor, sus adaptadores se escriben contra la documentación y la batería de contrato, y se quedan en `experimental` hasta que Oscar consiga las claves de prueba.

## Lo que sigue siendo de Oscar

Nada de esto detiene el trabajo; está en `docs/FINAL-REVIEW.md` y `docs/BLOCKED.md`.

- Leer los informes del revisor y las pruebas de precios y pagos antes de aceptar dinero real.
- Hacer el recorrido completo como cliente y como administrador.
- Conseguir las claves de sandbox y pedir a cada pasarela confirmación por escrito.
- Sustituir las páginas legales provisionales, elegir la marca, desplegar y poner las claves reales.

## Fuentes

- https://code.claude.com/docs/en/claude-projects
- https://code.claude.com/docs/en/cloud-environments
