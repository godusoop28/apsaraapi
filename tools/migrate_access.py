"""
Migración de las bases Access de APSARA y ASHIR al modelo de la plataforma.

Uso (Windows, con el controlador "Microsoft Access Driver (*.mdb, *.accdb)" de 64 bits):

    python -I tools/migrate_access.py --apsara RUTA\\APSARA.mdb --ashir RUTA\\ASHIR.mdb --out RUTA\\salida.json

El archivo de salida contiene DATOS REALES de clientes e inversionistas:
NUNCA lo agregues al repositorio (.gitignore ya excluye *.json de /data y /private).
Después cárgalo con:  npm run import -- RUTA\\salida.json

Notas:
- Se abre cada .mdb en modo sólo lectura; no se modifica.
- No se migran contraseñas de la tabla Personal ni imágenes (Photo, IDAnverso, IDReverso).
- Además del modelo normalizado, se guarda una copia fiel ("legacy") de todas las tablas.
"""

import argparse
import datetime as dt
import decimal
import json
import re
import unicodedata
from collections import defaultdict

import pyodbc

BINARY_COLS = {"Photo", "IDAnverso", "IDReverso"}
SECRET_COLS = {"Contraseña", "Clave"}  # Clave sólo se omite en Personal / Usuarios
SKIP_LEGACY_TABLES = {"Usuarios"}


def connect(path):
    return pyodbc.connect(
        f"DRIVER={{Microsoft Access Driver (*.mdb, *.accdb)}};DBQ={path};ReadOnly=1"
    )


def rows(cur, table):
    cur.execute(f"SELECT * FROM [{table}]")
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def jsonable(v):
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, dt.datetime):
        if v.year == 1899 and v.month == 12 and v.day == 30:
            return v.strftime("%H:%M:%S")
        return v.strftime("%Y-%m-%d") if v.time() == dt.time(0) else v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, (bytes, bytearray)):
        return None
    return v


def s(v):
    if v is None:
        return ""
    return str(v).strip()


def d(v):
    if isinstance(v, dt.datetime):
        if v.year < 1900:
            return ""
        return v.strftime("%Y-%m-%d")
    return ""


def hm(v):
    if isinstance(v, dt.datetime):
        return v.strftime("%H:%M")
    return "12:00"


def cents(v):
    if v is None:
        return 0
    return int((decimal.Decimal(str(v)) * 100).quantize(decimal.Decimal("1"), rounding=decimal.ROUND_HALF_UP))


def pct(v):
    """Tasa decimal de Access (0.04) -> porcentaje con 4 decimales (4.0)."""
    if not v:
        return 0
    return round(float(v) * 100, 4)


def title(v):
    return s(v)


EXPENSE_KINDS = ("gastos", "gps", "seguro")


def kind_of(concept):
    c = s(concept).upper()
    if c.startswith("CAPITAL") or c.startswith("CAP "):
        return "capital"
    if c.startswith("INT") or c.startswith("REND"):
        return "interes"
    if "GPS" in c:
        return "gps"
    if "SEGURO" in c:
        return "seguro"
    if c.startswith("GTOS") or c.startswith("GASTOS") or c.startswith("COM"):
        return "gastos"
    return "otro"


def number_in(concept, fallback):
    m = re.search(r"(\d+)\s*$", s(concept))
    return int(m.group(1)) if m else fallback


def person_type(v):
    t = s(v).upper()
    return "Persona moral" if "MORAL" in t else "Persona física"


def sex(v):
    t = s(v).upper()
    if t.startswith("M"):
        return "Mujer"
    if t.startswith("H"):
        return "Hombre"
    return None


def method(v):
    return "efectivo" if s(v).upper().startswith("EFEC") else "transferencia"


def addr(r, suffix, states):
    return {
        "street": s(r.get(f"Direccion{suffix}")),
        "colony": s(r.get(f"Colonia{suffix}")),
        "municipality": s(r.get(f"Municipio{suffix}")),
        "state": states.get(r.get(f"IdEstado{suffix}"), ""),
        "zip": s(r.get(f"CP{suffix}")),
    }


def contact(r, suffix=""):
    return {
        "home": s(r.get(f"TelCasa{suffix}")),
        "work": s(r.get(f"TelTrabajo{suffix}")),
        "mobile": s(r.get(f"TelMovil{suffix}")),
        "whatsapp": s(r.get(f"Whats{suffix}")),
        "email": s(r.get(f"Mail{suffix}")),
    }


CLIENT_DOCS = [
    ("INE", "INE / identificación oficial", "Identificación"),
    ("Pasaporte", "Pasaporte", "Identificación"),
    ("Licencia", "Licencia de conducir", "Identificación"),
    ("Luz", "Recibo de luz", "Domicilio"),
    ("Agua", "Recibo de agua", "Domicilio"),
    ("Telefono", "Recibo de teléfono", "Domicilio"),
    ("Predial", "Predial", "Domicilio"),
    ("RFCDoc", "Constancia RFC", "Fiscal"),
    ("CURPDoc", "CURP", "Fiscal"),
    ("SATDoc", "Constancia de situación fiscal", "Fiscal"),
    ("EstadosCuenta", "Estados de cuenta", "Financiero"),
    ("EstadoCuenta", "Estados de cuenta", "Financiero"),
    ("InfoAval", "Información del aval", "Aval"),
    ("Garantias", "Documentos de garantías", "Garantías"),
]


def documents(r, prefix):
    out = []
    for col, label, group in CLIENT_DOCS:
        if col in r:
            out.append({"id": f"{prefix}-{col.lower()}", "label": label, "group": group, "status": "Disponible" if r[col] else "Pendiente"})
    return out


def employment(r, states, activity_col):
    return {
        "education": s(r.get("Formacion")),
        "occupation": s(r.get("Ocupacion")),
        "experience": s(r.get("Experiencia")),
        "activity": s(r.get(activity_col)),
        "company": s(r.get("Empresa")),
        "industry": s(r.get("Giro")),
        "address": addr(r, "Emp", states),
        "phone": s(r.get("TelEmp")),
        "extension": s(r.get("ExtEmp")),
        "website": s(r.get("Web")),
        "email": s(r.get("MailEmp")),
    }


def fix_placeholder_annuity(credit, rows):
    """
    En Access, las cuotas futuras de créditos de pago fijo (p. ej. arrendamientos) guardan como
    importe de CAPITAL el monto total del crédito hasta que se pagan; Access las recalcula al cobrar.
    Se reconstruyen con la misma regla que muestran las cuotas ya pagadas:
      pago fijo = capital + interés neto x (1 + IVA);  interés neto = saldo x tasa / (1 + IVA).
    """
    P = credit["principalCents"]
    cap = sorted([r for r in rows if r["kind"] == "capital"], key=lambda r: (r["dueDate"], r["n"]))
    if len(cap) < 3 or credit.get("closedStatus"):
        return 0
    bad = [r for r in cap if r["originalCents"] >= P * 0.9 and r["paidCents"] == 0]
    if not bad:
        return 0
    good = [r for r in cap if r not in bad]
    ints = {r["dueDate"]: r for r in rows if r["kind"] == "interes"}
    first = good[0] if good else None
    i1 = ints.get(first["dueDate"]) if first else None
    if not first or not i1 or not i1.get("vatCents"):
        return 0
    iva = i1["vatCents"] / i1["originalCents"]
    payment = first["originalCents"] + i1["originalCents"] * (1 + iva)
    rate_gross = (i1["originalCents"] * (1 + iva)) / max(1, P)  # tasa con IVA sobre el saldo inicial
    balance = P - sum(r["originalCents"] for r in good)
    for k, r in enumerate(bad):
        it = ints.get(r["dueDate"])
        gross_int = balance * rate_gross
        net_int = gross_int / (1 + iva)
        capital = balance if k == len(bad) - 1 else max(0, payment - gross_int)
        r["originalCents"] = int(round(capital))
        r["concept"] = r["concept"] + " (recalculada)"
        if it and it["paidCents"] == 0:
            it["originalCents"] = int(round(net_int))
            it["vatCents"] = int(round(net_int * iva))
        balance -= capital
    return len(bad)


def migrate_company(cid, path):
    p = "ap" if cid == "apsara" else "as"
    P = "AP" if cid == "apsara" else "AS"
    con = connect(path)
    cur = con.cursor()
    tables = [t.table_name for t in cur.tables(tableType="TABLE")]
    T = {t: rows(cur, t) for t in tables}

    # ---------- copia fiel ----------
    legacy = []
    for t in tables:
        if t in SKIP_LEGACY_TABLES:
            continue
        for i, r in enumerate(T[t]):
            clean = {}
            for k, v in r.items():
                if k in BINARY_COLS:
                    continue
                if t == "Personal" and k in SECRET_COLS:
                    continue
                clean[k] = jsonable(v)
            legacy.append({"company": cid, "table": t, "n": i + 1, "row": clean})

    states = {r["IdEstado"]: title(r["Estado"]) for r in T.get("Estados", [])}
    entities = {r["IdEntidad"]: s(r["Nombre"]) for r in T.get("Entidades", [])}

    # ---------- identidad: IdEntidad compartido con nombres incompatibles ----------
    # En Access hay registros distintos (p. ej. hermanos con los mismos apellidos) que comparten IdEntidad. Antes se
    # fusionaban en una sola persona y los datos del último registro pisaban los del primero. Ahora sólo se fusionan si
    # los nombres son compatibles (uno contiene todas las palabras del otro, sin acentos ni signos); si no, cada registro
    # conserva su propia persona y queda marcado para revisión. Nunca se fusiona por apellidos ni entre empresas.
    def norm_name(v):
        t = unicodedata.normalize("NFKD", s(v).upper())
        t = "".join(ch for ch in t if not unicodedata.combining(ch))
        return {w for w in re.sub(r"[^A-Z ]", " ", t).split() if len(w) > 1}

    def names_compatible(a, b):
        A, B = norm_name(a), norm_name(b)
        return not A or not B or A <= B or B <= A

    def identity_splits(rows, idcol):
        by_ent = defaultdict(list)
        for x in rows:
            if x.get("IdEntidad"):
                by_ent[x["IdEntidad"]].append(x)
        split = {}
        for ent, lst in by_ent.items():
            anchor = entities.get(ent) or s(lst[0]["Nombre"])
            for x in lst:
                if not names_compatible(s(x["Nombre"]) or anchor, anchor):
                    split[x[idcol]] = ent
        return split
    freqs = {r["IdFrecuencia"]: s(r["Frecuencia"]) for r in T.get("Frecuencias", [])}

    # ---------- bancos y cuentas ----------
    banks = [
        {"id": f"{p}-bk-{r['IdBanco']}", "companyId": cid, "legacyId": str(r["IdBanco"]), "key": f"{P}-B{r['IdBanco']:02d}",
         "name": s(r["Nombre"]), "branch": s(r["Sucursal"]), "location": s(r["Ubicacion"]), "contact": s(r["Contacto"]),
         "position": s(r["Puesto"]), "phone": s(r["Tel"])}
        for r in T.get("Bancos", [])
    ]
    accounts = [
        {"id": f"{p}-ac-{r['IdCuenta']}", "companyId": cid, "legacyId": str(r["IdCuenta"]), "bankId": f"{p}-bk-{r['IdBanco']}",
         "alias": s(r["Titular"]) or s(r["Cuenta"]), "masked": s(r["Cuenta"]), "holder": s(r["Titular"]),
         "partida": str(r["Partida"] or ""), "openingCents": 0,
         "status": "Activa" if s(r["Status"]).upper().startswith("ACT") else "Inactiva"}
        for r in T.get("DetalleBancos", [])
    ]

    # ---------- promotores ----------
    promoters = []
    for r in T.get("Promotores", []):
        promoters.append({"id": f"{p}-pr-{r['IdPromotor']}", "companyId": cid, "legacyId": str(r["IdPromotor"]), "key": s(r["Clave"]) or f"P{r['IdPromotor']}",
                          "name": s(r["Nombre"]), "scope": "Créditos", "commissionPct": 0})
    for r in T.get("Promotores2", []):
        promoters.append({"id": f"{p}-pi-{r['IdPromotor2']}", "companyId": cid, "legacyId": str(r["IdPromotor2"]), "key": s(r["Clave"]) or f"PI{r['IdPromotor2']}",
                          "name": s(r["Nombre"]), "scope": "Inversiones", "commissionPct": 0})
    com_by_client = defaultdict(list)
    for r in T.get("DetalleCom", []):
        com_by_client[r["IdCliente"]].append((r["IdPromotor"], r["Comision"]))
    for pr in promoters:
        for lst in com_by_client.values():
            for pid, c in lst:
                if pr["id"] == f"{p}-pr-{pid}" and c:
                    pr["commissionPct"] = pct(c)

    # ---------- cobros ----------
    cobros = {r["IdCobro"]: r for r in T.get("Cobros", [])}
    det_cobros = defaultdict(list)
    for r in T.get("DetalleCobros", []):
        det_cobros[r["IdCobro"]].append(r)
    paid_by_doc = defaultdict(lambda: {"bal": 0, "mor": 0, "iva": 0, "last": ""})
    for idc, lst in det_cobros.items():
        cb = cobros.get(idc)
        if not cb or s(cb["Status"]).upper().startswith("CANC"):
            continue
        for x in lst:
            a = paid_by_doc[x["IdDocumento"]]
            a["bal"] += cents(x.get("PagoSaldo"))
            a["mor"] += cents(x.get("PagoMorat"))
            a["iva"] += cents(x.get("PagoIVA"))
            a["last"] = max(a["last"], d(cb["Fecha"]))

    method_by_client = defaultdict(lambda: defaultdict(int))
    for cb in cobros.values():
        method_by_client[cb["IdCliente"]][method(cb["FormaPago"])] += 1

    # ---------- clientes (personas) y créditos ----------
    clientes = sorted(T.get("Clientes", []), key=lambda r: (d(r["Fecha"]) or "0000", r["IdCliente"]))
    det_cli = defaultdict(list)
    for r in T.get("DetalleClientes", []):
        det_cli[r["IdCliente"]].append(r)
    docs_by_cli = defaultdict(list)
    for r in T.get("DetalleDocumentos", []):
        docs_by_cli[r["IdCliente"]].append(r)

    clients, credits, installments, guarantors, guarantees, collections, documents_out = {}, [], [], [], [], [], []

    def person_id(kind, r, idcol, split=None):
        ent = r.get("IdEntidad")
        if ent and not (split and r[idcol] in split):
            return f"{p}-{kind}-{ent}", ent
        return f"{p}-{kind}-x{r[idcol]}", None

    split_cl = identity_splits(clientes, "IdCliente")

    for r in clientes:
        clid, ent = person_id("cl", r, "IdCliente", split_cl)
        name = s(r["Nombre"]) or entities.get(ent, "") or f"Cliente {r['IdCliente']}"
        st = s(r["Status"]).upper()
        refs = []
        for k in (1, 2, 3):
            nm = s(r.get(f"NombreRP{k}"))
            if not nm:
                continue
            refs.append({"id": f"{p}-rf-{r['IdCliente']}-{k}", "name": nm, "relation": s(r.get(f"RelacionRP{k}")), "yearsKnown": s(r.get(f"AntiguedadRP{k}")),
                         "address": addr(r, f"RP{k}", states),
                         "phones": " / ".join(x for x in [s(r.get(f"TelCasaRP{k}")), s(r.get(f"TelTrabajoRP{k}")), s(r.get(f"TelMovilRP{k}"))] if x),
                         "whatsapp": s(r.get(f"WhatsRP{k}")), "email": s(r.get(f"MailRP{k}")),
                         "contact": s(r.get(f"ContactoRP{k}")) or None, "position": s(r.get(f"PuestoRP{k}")) or None})
        dep = re.sub(r"\D", "", s(r.get("DepEco")))
        client = {
            "id": clid, "companyId": cid, "legacyId": str(ent or r["IdCliente"]), "key": f"{P}-C{(ent or r['IdCliente']):04d}",
            "name": name, "personType": person_type(r["Tipo"]), "sex": sex(r["Sexo"]),
            "birthDate": d(r.get("FchaNac")) or None, "birthPlace": s(r.get("LugarNac")) or None,
            "constitutionDate": d(r.get("FchaConst")) or None, "legalRep": s(r.get("RepLegal")) or None,
            "maritalStatus": s(r.get("EdoCivil")) or None, "spouse": s(r.get("Conyuge")) or None, "maritalRegime": s(r.get("RegMat")) or None,
            "dependents": int(dep) if dep else None,
            "status": "Activo" if st == "ACTIVO" else "Inactivo",
            "rfc": s(r["RFC"]), "curp": s(r["CURP"]), "contact": contact(r), "address": addr(r, "", states),
            "employment": employment(r, states, "Talento"),
            "economic": {"annualSalaryCents": cents(r.get("SueldoAnual")), "bonusCents": cents(r.get("Aguinaldo")),
                         "profitSharingCents": cents(r.get("Utilidades")), "otherIncomeCents": cents(r.get("OtrasRentas"))},
            "references": refs, "documents": documents(r, f"{p}-doc-{r['IdCliente']}"), "notes": "",
            "createdAt": d(r["Fecha"]) or "2020-01-01",
        }
        if r["IdCliente"] in split_cl:
            se = split_cl[r["IdCliente"]]
            client["key"] = f"{P}-C{se:04d}-R{r['IdCliente']}"
            client["legacyId"] = f"{se}/{r['IdCliente']}"
            client["identityReview"] = f"IdEntidad {se} compartido en Access con otro registro de nombre distinto: no se fusionó (registro {r['IdCliente']})."
        prev = clients.get(clid)
        if prev:
            # la persona ya existe: conserva el alta más antigua y actualiza con los datos más recientes no vacíos
            created = prev["createdAt"]
            for k, v in client.items():
                if v not in (None, "", [], {}):
                    prev[k] = v
            prev["createdAt"] = created
            if st == "ACTIVO":
                prev["status"] = "Activo"
        else:
            clients[clid] = client

        crid = f"{p}-cr-{r['IdCliente']}"
        lines = det_cli.get(r["IdCliente"], [])
        cap_lines = [x for x in lines if kind_of(x["Concepto"]) == "capital"]
        cap_payments = sum((x["NumPagos"] or 0) for x in cap_lines)
        if (r.get("IntMesPagoFijo") or 0) > 0:
            mode = "pago_fijo"
        elif cap_payments <= 1:
            mode = "capital_total"
        else:
            mode = "saldos_insolutos"
        docs = docs_by_cli.get(r["IdCliente"], [])
        dues = sorted(d(x["Vencimiento"]) for x in docs if d(x["Vencimiento"]))
        int_dues = sorted(d(x["Vencimiento"]) for x in docs if kind_of(x["Concepto"]) == "interes" and d(x["Vencimiento"]))
        mc = method_by_client.get(r["IdCliente"], {})
        channel = max(mc, key=mc.get) if mc else ("efectivo" if cid == "ashir" else "transferencia")
        first_due = d(r.get("FchaPag")) or (int_dues[0] if int_dues else None)
        renewal = None
        if d(r.get("FechaRenov")):
            renewal = {"date": d(r["FechaRenov"]), "amountCents": cents(r.get("ImporteRenov")), "newDueDate": d(r.get("VencRenov")),
                       "rate": {"value": pct(r.get("TasaIntRenov")), "period": "mensual"},
                       "lateRate": {"value": pct(r.get("IntMoratRenov")), "period": "mensual"},
                       "previous": "", "next": "", "status": "Simulación pendiente de validar"}
        extra = []
        for x in lines:
            k = kind_of(x["Concepto"])
            if k in ("capital", "interes"):
                continue
            extra.append({"id": f"{p}-ex-{r['IdCliente']}-{x['Partida']}", "label": s(x["Concepto"]), "cents": cents(x["Importe"]), "kind": k})
        closed = {"PAGADO": "Liquidado", "CANCELADO": "Cancelado", "REESTRUCTURA": "Reestructurado"}.get(st)
        credit = {
            "id": crid, "companyId": cid, "legacyId": str(r["IdCliente"]), "key": s(r["Clave"]) or f"{P}-CR{r['IdCliente']}",
            "clientId": clid, "channel": channel,
            "planCode": " + ".join(f"{s(x['Concepto'])} x{x['NumPagos']} {freqs.get(x['IdFrecuencia'], '')}".strip() for x in lines)[:180] or mode,
            "mode": mode, "creditType": s(r["Tipo"]).title() or "Crédito",
            "startDate": d(r["Fecha"]) or (dues[0] if dues else "2020-01-01"),
            "firstDueDate": first_due,
            "dueDate": d(r.get("VencInicio")) or (dues[-1] if dues else d(r["Fecha"])),
            "paymentDay": int(first_due[8:10]) if first_due else None,
            "renewalDate": d(r.get("FechaRenov")) or None, "renewal": renewal,
            "principalCents": cents(r["Monto"]), "term": int(r["Plazo"] or 0), "termUnit": "meses",
            "rate": {"value": pct(r["TasaInteres"]), "period": "mensual"},
            "lateRate": {"value": pct(r["IntMoratorio"]), "period": "mensual"},
            "fixedConditions": (f"Pago fijo mensual de intereses: ${float(r['IntMesPagoFijo']):,.2f}" if (r.get("IntMesPagoFijo") or 0) > 0 else None),
            "fixedPaymentCents": cents(r["IntMesPagoFijo"]) if (r.get("IntMesPagoFijo") or 0) > 0 else None,
            "commissionPct": pct(r.get("Comision")) or None,
            "promoterIds": [f"{p}-pr-{pid}" for pid, _ in com_by_client.get(r["IdCliente"], [])],
            "notesGeneral": {"text": s(r.get("Observaciones1")), "author": "Sistema Access", "date": d(r["Fecha"])},
            "notesCollection": {"text": s(r.get("Observaciones2")), "author": "Sistema Access", "date": d(r["Fecha"])},
            "extraConcepts": extra,
            "legacyStatus": st,
            "closedStatus": closed,
        }
        credits.append(credit)
        documents_out.append({"id": f"contrato-credito--{crid}", "companyId": cid, "type": "contrato-credito", "sourceId": crid, "date": credit["startDate"], "version": "v1.0", "status": "Generado"})

        # persona relacionada (campos *2)
        if s(r.get("Nombre2")):
            guarantors.append({"id": f"{p}-rp-{r['IdCliente']}", "companyId": cid, "legacyId": str(r["IdCliente"]), "creditId": crid, "relation": "Aval",
                               "name": s(r["Nombre2"]), "rfc": s(r.get("RFC2")), "curp": s(r.get("CURP2")),
                               "contact": contact(r, "2"), "address": addr(r, "2", states), "mappingPending": True})

        # cuotas
        for x in docs:
            paid = paid_by_doc.get(x["IdDocumento"], {"bal": 0, "mor": 0, "iva": 0, "last": ""})
            orig = cents(x["Importe"])
            vat_rate = float(x.get("IVA") or 0)
            vat = int(round(orig * vat_rate)) if vat_rate else 0
            installments.append({
                "id": f"{p}-dd-{x['IdDocumento']}", "creditId": crid, "companyId": cid, "legacyId": str(x["IdDocumento"]),
                "docId": f"{P}-D{x['IdDocumento']}", "n": number_in(x["Concepto"], x["Partida"] or 0), "concept": s(x["Concepto"]),
                "kind": kind_of(x["Concepto"]), "dueDate": d(x["Vencimiento"]) or credit["startDate"],
                "originalCents": orig, "paidCents": paid["bal"], "lateFeeCents": paid["mor"], "lateFeePaidCents": paid["mor"],
                "vatCents": max(vat, paid["iva"]), "vatPaidCents": paid["iva"], "paidAt": paid["last"] or None,
            })
            if kind_of(x["Concepto"]) in EXPENSE_KINDS:
                # Gasto o gestión recuperable registrado en Access como partida de DetalleDocumentos.
                installments[-1]["expense"] = {
                    "folio": f"{P}-D{x['IdDocumento']}", "date": d(x["Vencimiento"]) or credit["startDate"], "description": "",
                    "notes": "Migrado de Access (DetalleDocumentos)", "createdBy": "Sistema Access", "createdAt": credit["startDate"], "origin": "access",
                }

        # garantías capturadas en la ficha del cliente (vehículos 1..4)
        for k in (1, 2, 3, 4):
            brand = s(r.get(f"Marca{k}"))
            if not brand:
                continue
            year_raw = re.sub(r"\D", "", s(r.get(f"Año{k}")))
            guarantees.append({
                "id": f"{p}-gv-{r['IdCliente']}-{k}", "companyId": cid, "legacyId": f"{r['IdCliente']}-{k}", "key": f"{P}-GV{r['IdCliente']}-{k}",
                "creditId": crid, "type": "Vehículo", "description": " ".join(x for x in [s(r.get(f"Tipo{k}")), brand, s(r.get(f"Modelo{k}")), s(r.get(f"Año{k}"))] if x),
                "identifier": s(r.get(f"Serie{k}")), "valueCents": cents(r.get(f"Valor{k}")), "appraisalDate": "",
                "documentRef": s(r.get(f"Factura{k}")), "status": "Vigente" if st == "ACTIVO" else "Liberada", "risk": "Medio", "photos": 0,
                "vehicle": {"vehicleType": s(r.get(f"Tipo{k}")), "brand": brand, "model": s(r.get(f"Modelo{k}")), "year": int(year_raw) if year_raw else 0,
                            "serial": s(r.get(f"Serie{k}")), "engine": s(r.get(f"Motor{k}")), "plates": s(r.get(f"Placas{k}")), "invoice": s(r.get(f"Factura{k}"))},
                "notes": "",
            })

    by_credit = defaultdict(list)
    for i in installments:
        by_credit[i["creditId"]].append(i)
    for c in credits:
        n = fix_placeholder_annuity(c, by_credit[c["id"]])
        if n:
            print(f"  {c['key']}: {n} cuotas de capital pendientes reconstruidas (pago fijo)")

    credit_ids = {c["id"] for c in credits}
    credit_status = {c["id"]: c["legacyStatus"] for c in credits}
    doc_ids = {i["id"] for i in installments}

    # ---------- garantías ----------
    det_gar = defaultdict(list)
    for r in T.get("DetalleGarantias", []):
        gid = r.get("IdGarantía") if "IdGarantía" in r else next(iter(r.values()))
        det_gar[gid].append(s(r.get("DetalleGarantia")))
    gtype = {"INMUEBLE": "Inmueble", "VEHICULO": "Vehículo", "MAQUINARIA": "Maquinaria"}
    for r in T.get("Garantias", []):
        crid = f"{p}-cr-{r['IdCliente']}"
        if crid not in credit_ids:
            continue
        detail = " · ".join(x for x in det_gar.get(r["IdGarantia"], []) if x)
        raw_t = s(r["Tipo"]).upper().replace("Í", "I")
        guarantees.append({
            "id": f"{p}-ga-{r['IdGarantia']}", "companyId": cid, "legacyId": str(r["IdGarantia"]), "key": f"{P}-G{r['IdGarantia']:04d}",
            "creditId": crid, "type": gtype.get(raw_t, "Otro"), "description": s(r["Descripcion"]) or s(r["Tipo"]) or "Garantía",
            "identifier": s(r["Documento"]), "valueCents": cents(r["Valor"]), "appraisalDate": "", "documentRef": s(r["Documento"]),
            "status": "Vigente" if credit_status.get(crid) == "ACTIVO" else "Liberada", "risk": "Medio", "photos": 0,
            "notes": (f"Tipo en Access: {s(r['Tipo'])}. " if raw_t and raw_t not in gtype else "") + detail,
        })

    # ---------- cobros ----------
    seq_collection = 0
    for idc, cb in sorted(cobros.items()):
        crid = f"{p}-cr-{cb['IdCliente']}"
        if crid not in credit_ids:
            continue
        allocs, extras = [], []
        for x in det_cobros.get(idc, []):
            if not x["IdDocumento"]:
                # Cargo suelto del catálogo Conceptos (anualidad GPS, comisión, revisión…): se cobra en el mismo recibo.
                k = kind_of(x["Concepto"])
                extras.append({"id": f"{p}-cx-{idc}-{len(extras) + 1}", "label": s(x["Concepto"]), "cents": cents(x.get("PagoSaldo")) + cents(x.get("PagoMorat")),
                               "kind": k, "vatCents": cents(x.get("PagoIVA")), "legacyReview": k == "otro"})
                continue
            allocs.append({"installmentId": f"{p}-dd-{x['IdDocumento']}", "concept": s(x["Concepto"]), "dueDate": d(x["Vencimiento"]),
                           "kind": kind_of(x["Concepto"]), "toBalanceCents": cents(x.get("PagoSaldo")), "toLateFeeCents": cents(x.get("PagoMorat")),
                           "toVatCents": cents(x.get("PagoIVA"))})
        kinds = {a["kind"] for a in allocs}
        folio_n = cb["Folio"] or idc
        seq_collection = max(seq_collection, folio_n)
        canc = s(cb["Status"]).upper().startswith("CANC")
        orphans = [a for a in allocs if a["installmentId"] not in doc_ids]
        collections.append({
            "id": f"{p}-cb-{idc}", "companyId": cid, "legacyId": str(idc), "folio": f"{P}-CB-{folio_n}" + (f"-{idc}" if any(c["folio"] == f"{P}-CB-{folio_n}" for c in collections) else ""),
            "creditId": crid, "movementType": "Abono a capital" if kinds == {"capital"} else ("Recuperación de gastos" if kinds and kinds <= set(EXPENSE_KINDS) else ("Pago de conceptos" if not kinds and extras else "Cobro de cuota")),
            "recordedAt": d(cb["FchaReg"]) or d(cb["Fecha"]), "paidAt": d(cb["Fecha"]) or d(cb["FchaReg"]), "time": hm(cb["Hora"]),
            "method": method(cb["FormaPago"]), "bank": s(cb["Banco"]) or None, "reference": s(cb["Referencia"]) or None,
            "invoice": s(cb.get("Factura")) or None, "allocations": allocs, "extras": extras,
            "notes": s(cb["Observaciones"]) + (f" [{len(orphans)} partida(s) de cuotas eliminadas en Access]" if orphans else ""),
            "status": "Cancelado" if canc else "Emitido", "operator": "Sistema Access",
        })
        documents_out.append({"id": f"recibo-cobro--{p}-cb-{idc}", "companyId": cid, "type": "recibo-cobro", "sourceId": f"{p}-cb-{idc}",
                              "date": d(cb["Fecha"]), "version": "v1.0", "status": "Generado"})

    # ---------- inversionistas e inversiones ----------
    investors, investments, inv_movs = {}, [], []
    inversores = sorted(T.get("Inversores", []), key=lambda r: (d(r["Fecha"]) or "0000", r["IdInversor"]))
    docs2 = defaultdict(list)
    for r in T.get("DetalleDocumentos2", []):
        docs2[r["IdInversor"]].append(r)
    pagos = {r["IdPago"]: r for r in T.get("Pagos", [])}
    det_pagos = defaultdict(list)
    for r in T.get("DetallePagos", []):
        det_pagos[r["IdPago"]].append(r)
    doc2_owner = {r["IdDocumento"]: r["IdInversor"] for r in T.get("DetalleDocumentos2", [])}
    # Inversores.PagoRend → frecuencia de pago. Equivalencias de la tabla Frecuencias de Access (MEN 1, BIM 2, TRIM 3,
    # QTM 4, SEM 6, ANUAL 12, UNICA 0). Un valor sin equivalencia NO se convierte en «Mensual»: queda «Por confirmar» y se
    # conserva el original en legacyFrequency (sus rendimientos no se marcan exigibles hasta mapearlo).
    freq_map = {"MES": ("Mensual", None), "MEN": ("Mensual", None), "MENSUAL": ("Mensual", None), "BIM": ("Bimestral", None), "TRIM": ("Trimestral", None),
                "QTM": ("Personalizada", 4), "SEM": ("Semestral", None), "ANUAL": ("Anual", None), "VENC": ("Al vencimiento", None), "UNICA": ("Al vencimiento", None)}

    def inv_frequency(v):
        raw = s(v).upper()
        f, m = freq_map.get(raw, ("Por confirmar", None))
        return f, m, (None if raw in freq_map else (raw or "sin dato"))

    split_iv = identity_splits(inversores, "IdInversor")
    sched_n = {}  # DetalleDocumentos2.IdDocumento → número de mes en el calendario de su inversión
    personal = {r["IdPersonal"]: s(r["Nombre"]) for r in T.get("Personal", [])}

    for r in inversores:
        ivid, ent = person_id("iv", r, "IdInversor", split_iv)
        bens = []
        for k in (1, 2):
            nm = s(r.get(f"NombreB{k}"))
            if not nm:
                continue
            bens.append({"id": f"{p}-bn-{r['IdInversor']}-{k}", "name": nm, "relation": s(r.get(f"RelacionB{k}")), "pct": pct(r.get(f"PorcentB{k}")) if (r.get(f"PorcentB{k}") or 0) <= 1 else float(r.get(f"PorcentB{k}")),
                         "rfc": s(r.get(f"RFCB{k}")), "curp": s(r.get(f"CURPB{k}")), "address": addr(r, f"B{k}", states),
                         "phones": " / ".join(x for x in [s(r.get(f"TelCasaB{k}")), s(r.get(f"TelTrabajoB{k}")), s(r.get(f"TelMovilB{k}"))] if x),
                         "whatsapp": s(r.get(f"WhatsB{k}")), "email": s(r.get(f"MailB{k}"))})
        inv_person = {
            "id": ivid, "companyId": cid, "legacyId": str(ent or r["IdInversor"]), "key": f"{P}-I{(ent or r['IdInversor']):04d}",
            "name": s(r["Nombre"]) or entities.get(ent, "") or f"Inversionista {r['IdInversor']}", "personType": person_type(r["Tipo"]),
            "contact": contact(r), "address": addr(r, "", states), "rfc": s(r["RFC"]), "curp": s(r["CURP"]),
            "birthDate": d(r.get("FchaNac")) or None, "constitutionDate": d(r.get("FchaConst")) or None, "legalRep": s(r.get("RepLegal")) or None,
            "maritalStatus": s(r.get("EdoCivil")) or None, "maritalRegime": s(r.get("RegMat")) or None,
            "employment": employment(r, states, "Actividad"),
            "economic": {"annualSalaryCents": 0, "bonusCents": 0, "profitSharingCents": 0, "otherIncomeCents": 0, "fundsOrigin": s(r.get("OrigenRec")) or None},
            "beneficiaries": bens, "documents": documents(r, f"{p}-idoc-{r['IdInversor']}"), "notes": "", "createdAt": d(r["Fecha"]) or "2020-01-01",
        }
        if r["IdInversor"] in split_iv:
            se = split_iv[r["IdInversor"]]
            inv_person["key"] = f"{P}-I{se:04d}-R{r['IdInversor']}"
            inv_person["legacyId"] = f"{se}/{r['IdInversor']}"
            inv_person["identityReview"] = f"IdEntidad {se} compartido en Access con otro registro de nombre distinto: no se fusionó (registro {r['IdInversor']})."
        prev = investors.get(ivid)
        if prev:
            created = prev["createdAt"]
            for k, v in inv_person.items():
                if v not in (None, "", [], {}):
                    prev[k] = v
            prev["createdAt"] = created
        else:
            investors[ivid] = inv_person

        inid = f"{p}-in-{r['IdInversor']}"
        sched_docs = docs2.get(r["IdInversor"], [])
        cap_doc = [x for x in sched_docs if kind_of(x["Concepto"]) == "capital"]
        rend = sorted([x for x in sched_docs if kind_of(x["Concepto"]) != "capital"], key=lambda x: (d(x["Vencimiento"]), x["IdDocumento"]))
        start = d(r["Fecha"]) or "2020-01-01"
        due = d(cap_doc[0]["Vencimiento"]) if cap_doc else ""
        pm = defaultdict(int)
        for pg in pagos.values():
            if pg["IdInversor"] == r["IdInversor"]:
                pm[method(pg["FormaPago"])] += 1
        channel = max(pm, key=pm.get) if pm else "transferencia"
        principal = cents(r["Monto"])
        schedule = []
        for i, x in enumerate(rend):
            sched_n[x["IdDocumento"]] = i + 1
            schedule.append({"n": i + 1, "date": d(x["Vencimiento"]), "capital": principal, "amount": cents(x["Importe"]), "concept": s(x["Concepto"]), "docId": f"{P}-R{x['IdDocumento']}"})
        freq, freq_months, freq_legacy = inv_frequency(r["PagoRend"])
        investments.append({
            "id": inid, "companyId": cid, "legacyId": str(r["IdInversor"]), "key": s(r["Clave"]) or f"{P}-IN{r['IdInversor']}",
            "investorId": ivid, "investmentType": f"Inversión · rendimiento {(freq if not freq_legacy else s(r['PagoRend']) or 'sin frecuencia').lower()}",
            "principalCents": principal, "channel": channel, "startDate": start, "firstPaymentDate": d(r.get("Fecha1Pago")) or (schedule[0]["date"] if schedule else None),
            "dueDate": due or (schedule[-1]["date"] if schedule else start), "term": int(r["Plazo"] or 0),
            "rate": {"value": pct(r["TasaRend"]), "period": "mensual"},
            "frequency": freq, "frequencyMonths": freq_months, "legacyFrequency": freq_legacy,
            "promoterId": None, "notes": s(r.get("Observaciones1")), "notesOps": s(r.get("Observaciones2")),
            "advisor": personal.get(r.get("IdPersonal")) or None,
            "vatApplies": bool(r.get("IVA")), "withholdingApplies": bool(r.get("RET")),
            "legacyStatus": s(r["Status"]).upper(),
            "schedule": schedule,
        })
        inv_movs.append({"id": f"{p}-ia-{r['IdInversor']}", "companyId": cid, "legacyId": str(r["IdInversor"]), "folio": f"{P}-AP-{r['IdInversor']}",
                         "investmentId": inid, "type": "Aportación", "recordedAt": start, "paidAt": start, "amountCents": principal, "method": channel,
                         "status": "Emitido", "notes": "Capital registrado en Access (migración)"})
        documents_out.append({"id": f"contrato-inversion--{inid}", "companyId": cid, "type": "contrato-inversion", "sourceId": inid, "date": start, "version": "v1.0", "status": "Generado"})

    inv_ids = {i["id"] for i in investments}
    seq_invmov = 0
    for idp, pg in sorted(pagos.items()):
        inid = f"{p}-in-{pg['IdInversor']}"
        if inid not in inv_ids:
            continue
        folio_n = pg["Folio"] or idp
        seq_invmov = max(seq_invmov, folio_n)
        lst = det_pagos.get(idp, [])
        y = [x for x in lst if kind_of(x["Concepto"]) != "capital"]
        c = [x for x in lst if kind_of(x["Concepto"]) == "capital"]
        st = "Cancelado" if s(pg["Status"]).upper().startswith("CANC") else "Emitido"
        base = {"companyId": cid, "investmentId": inid, "recordedAt": d(pg["FchaReg"]) or d(pg["Fecha"]), "paidAt": d(pg["Fecha"]) or d(pg["FchaReg"]),
                "method": method(pg["FormaPago"]), "bank": s(pg["Banco"]) or None, "reference": s(pg["Referencia"]) or None, "status": st}
        if y:
            gross = sum(cents(x.get("PagoSaldo")) for x in y)
            # Aplicación por partida (DetallePagos.IdDocumento → DetalleDocumentos2): el pago agrupado liquida cada mes.
            apps = [{"n": sched_n.get(x.get("IdDocumento"), 0), "cents": cents(x.get("PagoSaldo")), "docId": f"{P}-R{x['IdDocumento']}"}
                    for x in y if x.get("IdDocumento") and cents(x.get("PagoSaldo")) > 0 and sched_n.get(x.get("IdDocumento"))]
            vat = sum(cents(x.get("PagoIVA")) for x in y)
            ret = sum(cents(x.get("RETISR")) for x in y)
            inv_movs.append({**base, "id": f"{p}-ip-{idp}", "legacyId": str(idp), "folio": f"{P}-MI-{folio_n}", "type": "Rendimiento",
                             "amountCents": gross + vat - ret, "grossCents": gross, "vatCents": vat or None, "withholdingCents": ret or None,
                             "dueDate": min(d(x["Vencimiento"]) for x in y), "applications": apps if apps and sum(a["cents"] for a in apps) == gross else None, "notes": ", ".join(s(x["Concepto"]) for x in y) + (". " + s(pg["Observaciones"]) if s(pg["Observaciones"]) else "")})
        if c:
            # Signo de DetallePagos.PagoSaldo en partidas CAPITAL (evidencia: consulta ConSaldoCapital2 de Access, que suma
            # los negativos como aumentos y los positivos como disminuciones del capital): negativo = incremento de
            # capital; positivo = retiro. El importe se guarda positivo; el original con su signo queda en «legacy».
            amt = sum(cents(x.get("PagoSaldo")) for x in c)
            kind_c = "Aportación" if amt < 0 else "Retiro de capital"
            inv_movs.append({**base, "id": f"{p}-ic-{idp}", "legacyId": str(idp), "folio": f"{P}-MI-{folio_n}" + ("-C" if y else ""), "type": kind_c,
                             "amountCents": abs(amt), "dueDate": d(c[0]["Vencimiento"]),
                             "legacy": {"table": "DetallePagos", "idPago": str(idp), "concept": ", ".join(s(x["Concepto"]) for x in c), "pagoSaldoCents": amt,
                                        "evidence": "ConSaldoCapital2", "review": True if amt == 0 or any(cents(x.get("PagoSaldo")) * amt < 0 for x in c) else None},
                             "notes": ("Incremento de capital" if amt < 0 else "Pago de capital") + (". " + s(pg["Observaciones"]) if s(pg["Observaciones"]) else "")})
        documents_out.append({"id": f"recibo-inversion--{p}-ip-{idp}", "companyId": cid, "type": "recibo-inversion", "sourceId": f"{p}-ip-{idp}" if y else f"{p}-ic-{idp}",
                              "date": d(pg["Fecha"]), "version": "v1.0", "status": "Generado"})

    # ---------- catálogos ----------
    catalogs = {
        "estados": [{"id": f"{p}-st-{k}", "companyId": cid, "key": str(k), "name": v, "status": "Activo", "notes": ""} for k, v in states.items()],
        "frecuencias": [{"id": f"{p}-fq-{r['IdFrecuencia']}", "companyId": cid, "key": s(r["Frecuencia"]), "name": f"{s(r['Frecuencia'])} ({r['Valor']} mes(es))", "legacyKey": str(r["IdFrecuencia"]), "status": "Activo", "notes": ""} for r in T.get("Frecuencias", [])],
        "conceptos-cobro": [{"id": f"{p}-cc-{r['IdConcepto']}", "companyId": cid, "key": str(r["IdConcepto"]), "name": s(r["Descripcion"]), "legacyKey": str(r["IdConcepto"]), "status": "Activo", "notes": f"Importe sugerido ${float(r['Importe'] or 0):,.2f}"} for r in T.get("Conceptos", [])],
        "conceptos-pago": [{"id": f"{p}-cp-{r['IdConcepto2']}", "companyId": cid, "key": str(r["IdConcepto2"]), "name": s(r["Descripcion"]), "legacyKey": str(r["IdConcepto2"]), "status": "Activo", "notes": ""} for r in T.get("Conceptos2", [])],
        "proveedores": [{"id": f"{p}-pv-{r['IdProveedor']}", "companyId": cid, "key": str(r["IdProveedor"]), "name": s(r["Nombre"]), "status": "Activo", "notes": ""} for r in T.get("Proveedores", [])],
        "tipos-credito": [{"id": f"{p}-tc-{r['IdCredito']}", "companyId": cid, "key": s(r["Clave"]), "name": f"{s(r['Tipo']).title()} · {r['Plazo']} meses · {pct(r['TasaInteres'])}% mensual", "legacyKey": str(r["IdCredito"]), "status": "Activo", "notes": ""} for r in T.get("Creditos", [])],
        "tipos-inversion": [{"id": f"{p}-ti-{r['IdInversion']}", "companyId": cid, "key": s(r["Clave"]), "name": f"{s(r['Tipo']).title()} · {r['Plazo']} meses · {pct(r['TasaRend'])}% mensual", "legacyKey": str(r["IdInversion"]), "status": "Activo", "notes": ""} for r in T.get("Inversiones", [])],
        "promotores-credito": [{"id": f"{p}-cpc-{x['id']}", "companyId": cid, "key": x["key"], "name": x["name"], "status": "Activo", "notes": ""} for x in promoters if x["scope"] == "Créditos"],
        "promotores-inversion": [{"id": f"{p}-cpi-{x['id']}", "companyId": cid, "key": x["key"], "name": x["name"], "status": "Activo", "notes": ""} for x in promoters if x["scope"] == "Inversiones"],
    }
    # ---------- libro de tesorería (tabla Movimientos) ----------
    account_ids = {a["id"] for a in accounts}
    partida_of = {f"{p}-ac-{r['IdCuenta']}": s(r.get("Titular")).upper() for r in T.get("DetalleBancos", [])}
    ledger, seq_ledger = [], 0
    for r in sorted(T.get("Movimientos", []), key=lambda r: (d(r["Fecha"]) or "", r["IdMovimiento"])):
        acc = f"{p}-ac-{r['IdCuenta']}" if r["IdCuenta"] else None
        concept = s(r["Concepto"])
        admin = any(w in (partida_of.get(acc, "") + " " + concept.upper()) for w in ("NÓMINA", "NOMINA", "QUINCENA", "SERVICIOS", "UTILIDADES"))
        seq_ledger = max(seq_ledger, r["IdMovimiento"])
        ledger.append({
            "id": f"{p}-mv-{r['IdMovimiento']}", "companyId": cid, "legacyId": str(r["IdMovimiento"]), "folio": f"{P}-MV-{r['IdMovimiento']}",
            "date": d(r["Fecha"]), "time": hm(r["Hora"]), "dueDate": d(r["Vencimiento"]) or None,
            "type": "deposito" if s(r["TipoMov"]).upper().startswith("DEP") else "retiro",
            "accountId": acc if acc in account_ids else None, "method": method(r["FormaPago"]) if s(r["FormaPago"]) else "otro",
            "reference": s(r["Referencia"]), "amountCents": cents(r["Importe"]), "concept": concept, "party": entities.get(r["IdEntidad"], ""),
            "sourceKey": s(r["Clave"]) or None, "status": "Cancelado" if s(r["Status"]).upper().startswith("CANC") else "Emitido",
            "category": "administrativo" if admin else "operativo", "operator": "Sistema Access", "origin": "access",
        })

    staff = [{"companyId": cid, "legacyId": str(r["IdPersonal"]), "name": s(r["Nombre"]), "position": s(r.get("Puesto")), "department": s(r.get("Depto")),
              "email": s(r.get("Email")), "status": s(r.get("Status"))} for r in T.get("Personal", [])]

    entities_out = {
        "clients": list(clients.values()), "guarantors": guarantors, "promoters": promoters, "credits": credits, "installments": installments,
        "guarantees": guarantees, "collections": collections, "investors": list(investors.values()), "investments": investments,
        "investmentMovements": inv_movs, "banks": banks, "accounts": accounts, "documents": documents_out, "ledgerMovements": ledger,
    }
    seq = {"collection": seq_collection, "cash": 0, "invMov": seq_invmov, "credit": len(credits), "client": len(clients),
           "investor": len(investors), "investment": len(investments), "guarantee": len(guarantees), "expense": 0, "ledger": seq_ledger}
    return entities_out, catalogs, seq, legacy, staff


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apsara", required=True)
    ap.add_argument("--ashir", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out = {"generatedAt": dt.datetime.now().isoformat(timespec="seconds"), "entities": defaultdict(list), "catalogs": defaultdict(list), "seq": {}, "legacy": [], "staff": []}
    for cid, path in (("apsara", a.apsara), ("ashir", a.ashir)):
        ents, cats, seq, legacy, staff = migrate_company(cid, path)
        for k, v in ents.items():
            out["entities"][k].extend(v)
        for k, v in cats.items():
            out["catalogs"][k].extend(v)
        out["seq"][cid] = seq
        out["legacy"].extend(legacy)
        out["staff"].extend(staff)
        print(cid, {k: len(v) for k, v in ents.items()}, "legacy rows:", len(legacy))
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, default=jsonable)
    print("OK ->", a.out)


if __name__ == "__main__":
    main()
