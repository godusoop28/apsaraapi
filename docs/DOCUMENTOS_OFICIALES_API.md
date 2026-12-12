# API · documentos oficiales de Word

Ver la descripción funcional y la matriz de campos en `apsaraweb/docs/DOCUMENTOS_OFICIALES.md`.

## Rutas (requieren sesión; montadas en `/api`)

| Ruta | Permiso | Descripción |
|---|---|---|
| `POST /templates/word` `{company, type, name, contentBase64}` | Plantillas / administrar | Normaliza el Word (≤ 6 MB), guarda la copia en `file_blobs` y registra la versión «pendiente de aprobación». Devuelve el reporte (campos, problemas, observaciones). |
| `GET /templates/:id/file` | Plantillas / consultar | Descarga la plantilla normalizada. |
| `POST /documents/preview` `{company, ctx}` | Documentos / crear + consultar el módulo | Vista previa (DOCX y PDF si hay conversor). No guarda nada. 423 si la plantilla conserva imágenes del cuerpo sin sanitizar. |
| `POST /documents/generate` `{company, ctx, context}` | Documentos / crear | Genera, guarda y registra en el historial (acción interna `registerWordDocument`). 409/422 si hay bloqueos; 423 si la plantilla conserva imágenes sin sanitizar. |
| `GET /documents/:id/docx\|pdf` | Documentos / consultar | Descarga del archivo emitido (no se regenera). |

`ctx = {type, sourceId, guaranteeId?, operationId?, guarantorId?, asOf?, manual?}`. Todos los campos se pueden corregir a mano (`manual`); el servidor valida importes, fechas, tasas y números, resuelve el resto desde el expediente (`resolveOfficialDoc`) y el expediente no cambia.

## Formatos de fábrica

`templates/<empresa>/<tipo>.docx` + `templates/manifest.json`: los 16 Word entregados por la empresa ya normalizados (`npx tsx tools/bundle-templates.ts <carpeta>` los regenera). Al arrancar, `seedBundledTemplates` (`src/docs/bundled.ts`) verifica cada archivo contra su huella y que no conserve imágenes sin sanitizar, lo guarda en `file_blobs` y lo registra como plantilla **Oficial** con la acción interna `installBundledTemplate`, salvo que la empresa ya tenga una oficial incorporada a mano o la misma versión de fábrica. Un error al instalar no impide arrancar.

## Módulos

- `src/docs/ooxml.ts` — lectura y escritura del paquete (fflate + @xmldom/xmldom).
- `src/docs/normalize.ts` — normalización y validación de plantillas (incluye validación del XML resultante y aviso de objetos incrustados).
- `src/docs/images.ts` — sanitización de imágenes del cuerpo (identificaciones): imagen en blanco del mismo tamaño, sin capa HD ni texto alternativo; los logotipos de encabezados y pies se conservan. `unsafeBodyImages` lo usa `render.ts` para bloquear la generación.
- `src/docs/render.ts` — llenado de marcadores, filas de garantías y leyenda de prueba.
- `src/docs/pdf.ts` — conversión opcional con LibreOffice local (`SOFFICE_PATH`): una conversión a la vez (cola en memoria), sin shell, 90 s máximo, temporales siempre eliminados. En Render (runtime Node, plan gratuito) no está disponible: ver §5 del documento funcional.
- `src/domain/officialdocs.ts`, `src/domain/amount-words.ts` — compartidos con el frontend (`npm run sync-domain`).

## Pruebas

`test/documentos.test.ts` (26 pruebas, datos ficticios, plantillas sintéticas construidas en código). La prueba 26 (conversión real con LibreOffice) se omite donde LibreOffice no está instalado. `npm test`.

## Registro

No se registran contenidos de documentos, RFC, CURP ni domicilios en logs: la bitácora guarda folio, tipo, expediente y versión de plantilla.
