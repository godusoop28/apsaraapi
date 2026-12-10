"""
Plan de corrección incremental (sólo lectura de Access).

Lee APSARA.mdb y ASHIR.mdb en modo de SÓLO LECTURA (DAO) y genera un JSON con lo que la base del sistema
necesita para reproducir la regla de moratorios de Express, SIN datos personales:

  installments[empresa][IdDocumento] = {
      "ratePct":   tasa moratoria de la partida en %  (DetalleDocumentos.IntMoratorio × 100),
      "saldoMoratCents": SaldoMorat del último cobro EMITIDO de la partida (DetalleSaldos2: Last(SaldoMorat)),
  }

El orden de «último» sigue Cobros.Fecha, Cobros.Folio e IdCobro (Access usa Last() sobre el orden físico).

Uso:
  python tools/plan_correcciones.py --apsara RUTA\\APSARA.mdb --ashir RUTA\\ASHIR.mdb --out plan.json

El JSON resultante contiene importes: NO se sube al repositorio (está en .gitignore como plan_*.json).
"""
import argparse
import decimal
import json
import sys

import win32com.client  # pywin32: DAO.DBEngine.120 (Microsoft Access Database Engine)


def cents(v):
    if v is None:
        return 0
    return int((decimal.Decimal(str(v)) * 100).quantize(decimal.Decimal("1"), rounding=decimal.ROUND_HALF_UP))


def pct(v):
    return float(round(decimal.Decimal(str(v)) * 100, 4))


def rows(db, sql):
    r = db.OpenRecordset(sql)
    names = [r.Fields(i).Name for i in range(r.Fields.Count)]
    out = []
    while not r.EOF:
        out.append({n: r.Fields(i).Value for i, n in enumerate(names)})
        r.MoveNext()
    r.Close()
    return out


def plan_company(path):
    eng = win32com.client.Dispatch("DAO.DBEngine.120")
    db = eng.OpenDatabase(path, False, True)  # exclusivo=False, sólo lectura=True
    try:
        inst = {}
        for r in rows(db, "SELECT IdDocumento, IntMoratorio FROM DetalleDocumentos"):
            if r["IntMoratorio"] is not None:
                inst[str(r["IdDocumento"])] = {"ratePct": pct(r["IntMoratorio"])}
        last = {}
        sql = (
            "SELECT DetalleCobros.IdDocumento, DetalleCobros.SaldoMorat, Cobros.Fecha, Cobros.Folio, Cobros.IdCobro "
            "FROM Cobros INNER JOIN DetalleCobros ON Cobros.IdCobro = DetalleCobros.IdCobro "
            "WHERE Cobros.Status = 'EMITIDO' ORDER BY Cobros.Fecha, Cobros.Folio, Cobros.IdCobro"
        )
        for r in rows(db, sql):
            last[str(r["IdDocumento"])] = r["SaldoMorat"]
        n_saldo = 0
        for doc, sm in last.items():
            c = cents(sm)
            if c > 0:
                inst.setdefault(doc, {})["saldoMoratCents"] = c
                n_saldo += 1
        return inst, n_saldo
    finally:
        db.Close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apsara", required=True)
    ap.add_argument("--ashir", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    plan = {"version": 1, "installments": {}, "resumen": {}}
    for cid, path in (("apsara", a.apsara), ("ashir", a.ashir)):
        inst, n_saldo = plan_company(path)
        plan["installments"][cid] = inst
        plan["resumen"][cid] = {"partidasConTasa": sum(1 for v in inst.values() if "ratePct" in v), "partidasConSaldoMorat": n_saldo}
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False)
    json.dump(plan["resumen"], sys.stdout, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
