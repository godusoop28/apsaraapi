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

## Reunión del 11/12/2026

- **Dominio:** `tools/sync-domain.mjs` copia también `money.ts` (aritmética exacta en centavos). La prueba 32 falla si `src/domain` difiere del front.
- **Acciones nuevas** (validadas con zod):
  - `reinvestYields` (Inversiones · registrar);
  - `modifyInvestmentConditions` (Inversiones · autorizar).
- **Acciones ampliadas:**
  - `registerInvestmentMovement` acepta `applications` y `requestId`;
  - `updateInvestmentTerms` acepta las frecuencias nuevas y `frequencyMonths`.
- **Sin migración de esquema:** los campos nuevos viven en `data` (JSONB).
- **Importador (`tools/migrate_access.py`):**
  - identidad por `IdEntidad` sólo si los nombres son compatibles;
  - frecuencias completas, con «Por confirmar» para valores desconocidos;
  - signo del capital según `ConSaldoCapital2`;
  - aplicaciones de rendimiento por partida;
  - `fixedPaymentCents` (`IntMesPagoFijo`).
- **Corrección de datos ya cargados:** `src/scripts/correcciones-reunion.ts`.
  - Corre en simulación por defecto.
  - `--apply` corrige frecuencias y el signo del capital.
  - `--identidades` además separa personas fusionadas.
  - `--rollback <run_id>` revierte la corrida.
  - Respalda en `correction_backup` y no borra registros previos.
- **Pruebas:** `test/reunion.test.ts` (34 casos); `npm test` suma 57.
