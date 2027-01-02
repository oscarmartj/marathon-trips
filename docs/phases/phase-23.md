# Fase 23: que la batería de pruebas signifique algo

**Objetivo:** probar lo que el sistema hace solo, quitar las pruebas que dependen del calendario o del azar, fijar con pruebas duraciones, topes y permisos, y corregir lo que salió al hacerlo.

**Reglas de la fase:** las de `docs/autonomous.md` y `.claude/rules/`. Sin modo real, claves reales, cuentas externas ni correos a personas. Nada probado contra Stripe real.

| # | Tarea | PR | Riesgo | Depende de | Estado |
|---|---|---|---|---|---|
| 23.1 | Una prueba arranca la aplicación real con tareas y programaciones; el despliegue pasa `JOBS_WORKERS`. | #205 (`fd6cd91f`) | Medio | — | Hecha |
| 23.2 | Ejemplos de firma fijos para Stripe, Pin y Airwallex, y las baterías de disputas, reembolsos y conciliación contra el Stripe falso. | — | Alto | 22.2 | Pendiente: desbloqueada por la 22.2; espera el visto bueno de Oscar |
| 23.3 | Las fechas de las pruebas salen de hoy; simulador de reloj y guarda contra fechas escritas a mano. | #210 (`1fdda90b`) | Medio | — | Hecha con pendientes |
| 23.4 | Orden de filas detrás de un cambio de reserva que fallaba, y pruebas intermitentes. | #206 (`e01a2bba`) | Medio | — | Hecha con pendientes |
| 23.5 | Revisión independiente de diez tareas antiguas que la tenían pendiente. | #209 (`83b5d48c`) | Medio | — | Hecha |
| 23.6 | Pruebas que fijan duraciones, topes de peticiones y la tabla de rutas y quién puede llamarlas. | #208 (`096f0a7b`) | Medio | — | Hecha |
| 23.7 | El panel dice qué interruptores necesita un sitio en marcha; primer arranque en la guía. | #207 (`a34926ae`) | Medio | — | Hecha |
| 23.8 | Avisos al personal sobre reembolsos. | — | Alto | 22.2 | Pendiente: desbloqueada por la 22.2; espera el visto bueno de Oscar |
| 23.9 | Corregir una transferencia ya registrada. | — | Alto | 22.2 | Pendiente: desbloqueada por la 22.2; espera el visto bueno de Oscar |
| 23.10 | Cada formulario declara cómo se envía y se comporta bien antes de que carguen los scripts. | #211 (`ff3eb39a`) | Alto | — | Hecha |
| 23.close | Cierre de fase 23 y documentos de cierre. | #212 | Bajo | todas las hechas | Hecha |

## Criterios de aceptación

Recogidos de las constancias `docs/done/23.N.md`; cómo se comprobó cada uno está allí. La 23.2, la 23.8 y la 23.9 no tienen constancia en `main`.

### 23.1 (plan `docs/plans/23.1-background-work-wiring-test.md`)
1. Una prueba comprueba el registro de tareas y programaciones y las recorre de punta a punta.
2. El barrido se comprueba sobre la tabla de trabajos.
3. Quitar el registro de un worker o de una programación hace fallar pruebas.
4. La prueba es aislada y determinista.
5. El despliegue de producción y de staging pasa `JOBS_WORKERS`, y la guía explica cómo arrancar sin tareas.
6. La regla queda escrita en `docs/orchestration.md`.

### 23.3 (plan `docs/plans/23.3-calendar-proof-tests.md`)
1. Las fechas del viaje de muestra salen de hoy y están en un solo módulo.
2. La batería simulada en fechas futuras pasa en lo que se ejecutó.
3. Una guarda detecta fechas escritas a mano que caducarían.
4. No se pierde ninguna aserción.

### 23.4 (plan `docs/plans/23.4-deterministic-tests.md`)
1. Cada fallo intermitente, con su causa arreglada o anotado como no reproducido.
2. Sin reintentos, saltos, esperas, límites como único cambio ni aserciones quitadas; sin migración.

### 23.5
1. Una revisión por tarea en `docs/reviews/`, con fecha, versión, veredicto y método, en 20 líneas como máximo.
2. Cada constancia apunta a su revisión.
3. Los hallazgos se describen solo por área.

### 23.6 (plan `docs/plans/23.6-security-properties.md`)
1. Las duraciones de sesiones y enlaces quedan fijadas por pruebas.
2. Los topes de peticiones quedan fijados por pruebas.
3. Una tabla escrita dice quién puede llamar a cada ruta (445) y falla si cambia.

### 23.7 (plan `docs/plans/23.7-fresh-server-switches.md`)
1. La API dice qué interruptores necesarios están apagados, solo a quien tiene permiso.
2. El panel lo avisa, de forma accesible, y el aviso desaparece al encenderlos.
3. La guía de despliegue tiene el paso de primer arranque.
4. Pruebas de API, web y navegador.
5. Sin dependencias ni migración.

### 23.10 (plan `docs/plans/23.10-forms-before-scripts.md`)
1. Inventario de todos los formularios.
2. Un solo mecanismo, seguro por defecto, accesible y compatible con la política de seguridad.
3. Las excepciones, con motivo.
4. Una prueba guardián.
5. El comportamiento, probado en el navegador.
6. Registros revisados.
7. Sin dependencias; textos traducidos.

## Revisión de Oscar

Los pasos y las decisiones pendientes están en `docs/FINAL-REVIEW.md`, "Prioridad al cerrar la fase 23".
