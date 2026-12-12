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

`ctx = {type, sourceId, guaranteeId?, operationId?, guarantorId?, asOf?, manual?}`. Sólo se aceptan campos manuales marcados como editables; los datos financieros se resuelven en el servidor (`resolveOfficialDoc`).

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
