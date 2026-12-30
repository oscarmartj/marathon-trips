# Revisión independiente de fix-owner-step-up: el propietario no repite el código salvo en acciones críticas

Revisor: Opus (tarea 23.5). Fecha: 2026-12-30. Se revisó el código de `main` en `fd6cd91f`, no el PR #129 original (este sería la ronda 2 que quedó pendiente).

- **Veredicto: "aprobar".** Los tres hallazgos de la ronda 1 están cerrados.
- **Qué hay hoy:** la zona cambió después con #130 (pruebas), 21.5 (código solo para algunos usos de un permiso) y 22.4 (entrada del personal).
- **Cómo:** lectura de `access.service`, `access.guard`, `permissions`, `session.service`, `staff-auth.service` y de todos los servicios que comprueban un permiso por dentro; 5 mutaciones, las cinco detectadas.
- **Quién tiene la exención:** solo un propietario, según sus roles leídos en cada petición, cuya sesión entró con el autenticador. Si pierde el rol, la pierde al momento.
- **Entrada con código de recuperación, o sesión anterior al cambio:** nunca la tiene, tampoco tras un código posterior. La base de datos impide cambiar ese dato después.
- **Claves de API:** no pueden usar ningún permiso con segundo factor.
- **Acciones críticas:** la lista exacta está fijada por una prueba: personal, roles, claves de API, cuentas y credenciales de pasarela, datos de cobro, destino de reembolsos manuales y borrado de datos personales.
- **Auditoría:** lo autorizado con la entrada queda marcado, también cuando el permiso se comprueba dentro de un servicio; un servicio no puede olvidarlo, porque la comprobación simple rechaza esos permisos.
- **Duración:** la exención acaba con la sesión (12 horas, o 2 sin usarla).
- **Permisos nuevos desde entonces:** siguen la regla general y la prueba de la lista exacta obliga a decidir si son críticos.
- **Seguimientos:** ninguno.
