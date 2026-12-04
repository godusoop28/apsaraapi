# Migración y validación (API)

La documentación funcional completa está en el repositorio web, en `docs/`:

- `CAMBIOS_REUNION_APSARA.md`
- `VALIDACION_FINANCIERA.md`
- `ANALISIS_SISTEMA_ACCESS.md`
- `MATRIZ_EQUIVALENCIAS_ACCESS.md` y `.csv`
- `REGLAS_FINANCIERAS_ACCESS.md`
- `AUDITORIA_MIGRACION.md`
- `COMPATIBILIDAD_REPORTES.md`
- `PENDIENTES_ACCESS.md`

## Cambios de esta versión

- **Migración `002_gastos_conciliacion_documentos`** (incremental y no destructiva).
  - Tablas nuevas: `ledger_movements`, `bank_imports`, `bank_lines`, `bank_reconciliations`, `stored_files`, `notification_reads`, `generated_docs`, `file_blobs` y `loan_applications`.
  - Índices únicos: `bank_lines(account_id, fingerprint)` y `notification_reads(user_id, key)`.
  - Agrega permisos por defecto para los módulos nuevos sin alterar los ya configurados.
- **Rutas nuevas:**
  - `POST /api/files` y `GET /api/files/:id`: autenticadas, con validación de tipo por los primeros bytes, límite de 6 MB y SHA-256.
  - `POST /api/public/applications`: devuelve 404 salvo con `FEATURE_EXTERNAL_APPLICATIONS=true`.
- **Acciones nuevas**, validadas con zod y con permiso por módulo: gastos, libro de bancos, conciliación, documentos, plantillas, notificaciones y estatus documental.
- **`src/scripts/import-merge.ts`**: carga incremental desde Access.
  - Corre en modo de prueba (dry-run) por defecto.
  - Opciones: `--report`, `--apply` (solo registros nuevos) y `--fill expense,extras`.
- **Pruebas:** `npm test`, 14 casos con datos ficticios.

## Reglas de seguridad

- No se versionan MDB, CSV, XLSX, JSON de migración ni `.env` (ver `.gitignore`).
- `Personal.Contraseña` y la tabla `Usuarios` no se migran.
- La bitácora no guarda contraseñas ni tokens.
