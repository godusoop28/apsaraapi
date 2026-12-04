<#
  Valida reglas financieras identificadas en las consultas de Access contra los registros históricos.
  Abre cada .mdb en modo SÓLO LECTURA y únicamente imprime agregados (conteos y porcentajes):
  no muestra nombres, RFC ni datos personales.

  Uso (Windows, controlador ACE de 64 bits):
    powershell -File tools\validar_reglas_access.ps1 -Apsara RUTA\APSARA.mdb -Ashir RUTA\ASHIR.mdb [-Json salida.json]
#>
param(
  [Parameter(Mandatory = $true)][string]$Apsara,
  [Parameter(Mandatory = $true)][string]$Ashir,
  [string]$Json
)
$ErrorActionPreference = 'Stop'

function Open-Mdb([string]$path) {
  $c = New-Object System.Data.OleDb.OleDbConnection "Provider=Microsoft.ACE.OLEDB.12.0;Data Source=$path;Mode=Read;"
  $c.Open(); return $c
}
function Get-Rows($con, [string]$sql) {
  $cmd = $con.CreateCommand(); $cmd.CommandText = $sql
  $da = New-Object System.Data.OleDb.OleDbDataAdapter $cmd
  $t = New-Object System.Data.DataTable; [void]$da.Fill($t); return , $t
}
function Test-Close([double]$a, [double]$b, [double]$tol = 0.02) { return [math]::Abs($a - $b) -le $tol }
function Get-Num($v) { if ($v -is [DBNull] -or $null -eq $v) { return 0.0 } return [double]$v }

$out = [ordered]@{}
foreach ($pair in @(@('apsara', $Apsara), @('ashir', $Ashir))) {
  $cid = $pair[0]; $con = Open-Mdb $pair[1]
  $r = [ordered]@{}
  $cols = (Get-Rows $con "SELECT TOP 1 * FROM DetalleDocumentos").Columns | ForEach-Object ColumnName
  $hasVat = $cols -contains 'IVA'

  # --- Créditos: datos base ---
  $cl = Get-Rows $con "SELECT IdCliente, Monto, Plazo, TasaInteres, IntMoratorio, Fecha, IntMesPagoFijo, Status FROM Clientes"
  $byId = @{}; foreach ($x in $cl.Rows) { $byId[[int]$x.IdCliente] = $x }
  $docs = Get-Rows $con "SELECT IdDocumento, IdCliente, Vencimiento, Concepto, Importe FROM DetalleDocumentos"

  # Regla 1: INT MES n (cuota ordinaria completa) = Monto x TasaInteres  (AnexarIntMesN / AnexarIntMesN1)
  # Regla 2: INT MES 0 = Monto x Tasa / 30 x (30 - día de otorgamiento), vence a fin de mes (AnexarIntMes0)
  # Regla 3: INT MES <plazo> (cierre) = Monto x Tasa / 30 x día de otorgamiento (AnexarIntMesF)
  $n1 = 0; $ok1 = 0; $n2 = 0; $ok2 = 0; $okEom = 0; $n3 = 0; $ok3 = 0; $recalc = 0
  foreach ($d in $docs.Rows) {
    $c = $byId[[int]$d.IdCliente]; if (-not $c) { continue }
    if ((Get-Num $c.IntMesPagoFijo) -gt 0) { continue }   # pago fijo: otra regla (saldos insolutos)
    $concept = [string]$d.Concepto; $imp = Get-Num $d.Importe
    $m = Get-Num $c.Monto; $t = Get-Num $c.TasaInteres
    if ($m -le 0 -or $t -le 0 -or $c.Fecha -is [DBNull]) { continue }
    $day = ([datetime]$c.Fecha).Day; $plazo = [int](Get-Num $c.Plazo)
    if ($concept -eq 'INT MES 0') {
      $n2++; if (Test-Close $imp ($m * $t / 30 * (30 - $day)) 0.05) { $ok2++ }
      $v = [datetime]$d.Vencimiento; if ($v.AddDays(1).Day -eq 1) { $okEom++ }
    } elseif ($concept -match '^INT MES (\d+)$') {
      $k = [int]$Matches[1]
      if ($k -eq $plazo -and $day -ne 30) { $n3++; if (Test-Close $imp ($m * $t / 30 * $day) 0.05) { $ok3++ } }
      elseif ($k -ge 1 -and $k -lt $plazo) { $n1++; if (Test-Close $imp ($m * $t) 0.05) { $ok1++ } else { $recalc++ } }
    }
  }
  $r['interes_ordinario_monto_x_tasa'] = [ordered]@{ regla = 'INT MES n = Monto x TasaInteres'; fuente = 'AnexarIntMesN/N1'; casos = $n1; coinciden = $ok1; difieren = $recalc; pct = if ($n1) { [math]::Round(100 * $ok1 / $n1, 1) } else { $null }; nota = 'Las diferencias corresponden a cuotas recalculadas por abonos a capital (ActualizarIntereses / ProrrateoIntereses).' }
  $r['interes_mes0_prorrateo'] = [ordered]@{ regla = 'INT MES 0 = Monto x Tasa / 30 x (30 - dia de otorgamiento); vence fin de mes'; fuente = 'AnexarIntMes0'; casos = $n2; coinciden = $ok2; vence_fin_de_mes = $okEom; pct = if ($n2) { [math]::Round(100 * $ok2 / $n2, 1) } else { $null } }
  $r['interes_cierre_prorrateo'] = [ordered]@{ regla = 'INT MES <plazo> = Monto x Tasa / 30 x dia de otorgamiento'; fuente = 'AnexarIntMesF'; casos = $n3; coinciden = $ok3; pct = if ($n3) { [math]::Round(100 * $ok3 / $n3, 1) } else { $null } }

  # Regla 4: moratorio = saldo vencido x IntMoratorio (cargo único, no diario) tras 10 días de gracia (DetalleSaldosX)
  $mor = Get-Rows $con "SELECT dc.Morat, dc.SaldoVenc, dc.PagoMorat, d.Vencimiento, c.Fecha AS FCobro, cl.IntMoratorio FROM ((DetalleCobros dc INNER JOIN Cobros c ON c.IdCobro = dc.IdCobro) INNER JOIN DetalleDocumentos d ON d.IdDocumento = dc.IdDocumento) INNER JOIN Clientes cl ON cl.IdCliente = d.IdCliente WHERE dc.Morat > 0 AND c.Status = 'EMITIDO'"
  $n4 = 0; $ok4 = 0; $grace = 0
  foreach ($x in $mor.Rows) {
    $n4++; if (Test-Close (Get-Num $x.Morat) ((Get-Num $x.SaldoVenc) * (Get-Num $x.IntMoratorio)) 0.05) { $ok4++ }
    if (([datetime]$x.FCobro - [datetime]$x.Vencimiento).TotalDays -gt 10) { $grace++ }
  }
  $r['moratorio'] = [ordered]@{ regla = 'Morat = SaldoVenc x IntMoratorio, cuando la fecha de cobro supera vencimiento + 10 dias'; fuente = 'DetalleSaldosX / DetalleSaldosZ'; casos = $n4; coinciden = $ok4; con_mas_de_10_dias = $grace; pct = if ($n4) { [math]::Round(100 * $ok4 / $n4, 1) } else { $null } }

  # Regla 5: IVA 16 % sobre lo cobrado (sólo bases con columna IVA)
  if ($hasVat) {
    $iva = Get-Rows $con "SELECT dc.Concepto, dc.PagoSaldo, dc.PagoMorat, dc.PagoIVA FROM DetalleCobros dc INNER JOIN Cobros c ON c.IdCobro = dc.IdCobro WHERE c.Status = 'EMITIDO' AND dc.PagoIVA > 0"
    $n5 = 0; $ok5 = 0; $byKind = @{}
    foreach ($x in $iva.Rows) {
      $n5++; $base = (Get-Num $x.PagoSaldo) + (Get-Num $x.PagoMorat)
      if (Test-Close (Get-Num $x.PagoIVA) ($base * 0.16) 0.05) { $ok5++ }
      $k = ([string]$x.Concepto).Split(' ')[0]; $byKind[$k] = 1 + [int]$byKind[$k]
    }
    $r['iva'] = [ordered]@{ regla = 'PagoIVA = (PagoSaldo + PagoMorat) x 0.16'; fuente = 'DetalleSaldosX / TransPagoIVA'; casos = $n5; coinciden = $ok5; pct = if ($n5) { [math]::Round(100 * $ok5 / $n5, 1) } else { $null }; conceptos = $byKind }
  } else {
    $r['iva'] = [ordered]@{ regla = 'Sin columnas de IVA en esta base'; casos = 0 }
  }

  # Regla 6: gastos y gestiones (GTOS*, GPS, COM*, GASTOS*): no generan interés ni moratorio
  $g = Get-Rows $con "SELECT d.IdDocumento, d.Concepto, d.Importe FROM DetalleDocumentos d WHERE d.Concepto NOT LIKE 'INT%' AND d.Concepto NOT LIKE 'CAPITAL%'"
  $gm = Get-Rows $con "SELECT COUNT(*) AS N FROM (DetalleCobros dc INNER JOIN DetalleDocumentos d ON d.IdDocumento = dc.IdDocumento) WHERE d.Concepto NOT LIKE 'INT%' AND d.Concepto NOT LIKE 'CAPITAL%' AND (dc.Morat > 0 OR dc.PagoMorat > 0)"
  $loose = Get-Rows $con "SELECT COUNT(*) AS N, SUM(dc.PagoSaldo) AS T FROM DetalleCobros dc INNER JOIN Cobros c ON c.IdCobro = dc.IdCobro WHERE dc.IdDocumento = 0 AND c.Status = 'EMITIDO'"
  $r['gastos'] = [ordered]@{ regla = 'Las partidas de gastos no generan interes ni moratorio'; partidas = $g.Rows.Count; importe = [math]::Round((($g.Rows | ForEach-Object { Get-Num $_.Importe }) | Measure-Object -Sum).Sum, 2); con_moratorio = [int]$gm.Rows[0].N; cargos_sueltos_catalogo = [int]$loose.Rows[0].N; importe_cargos_sueltos = [math]::Round((Get-Num $loose.Rows[0].T), 2) }

  # Regla 7: rendimientos REND MES = Monto x TasaRend (AnexarIntMesN2)
  $inv = Get-Rows $con "SELECT i.Monto, i.TasaRend, i.PagoRend, d.Concepto, d.Importe FROM Inversores i INNER JOIN DetalleDocumentos2 d ON d.IdInversor = i.IdInversor WHERE d.Concepto LIKE 'REND MES %' OR d.Concepto = 'REND MES' OR d.Concepto LIKE 'REND BIM%'"
  $n7 = 0; $ok7 = 0
  foreach ($x in $inv.Rows) {
    if ([string]$x.Concepto -match ' 0$') { continue }
    $mult = if ([string]$x.PagoRend -eq 'BIM') { 2 } else { 1 }
    $n7++; if (Test-Close (Get-Num $x.Importe) ((Get-Num $x.Monto) * (Get-Num $x.TasaRend) * $mult) 0.05) { $ok7++ }
  }
  $r['rendimientos'] = [ordered]@{ regla = 'REND = Monto x TasaRend (x2 si bimestral)'; fuente = 'AnexarIntMesN2/N2B'; casos = $n7; coinciden = $ok7; pct = if ($n7) { [math]::Round(100 * $ok7 / $n7, 1) } else { $null }; nota = 'Las diferencias corresponden a prorrateos (REND MES 0 / cierre) o cuotas actualizadas por retiros parciales (ActRendMen2A/B).' }

  # Regla 8: tolerancia de saldo (un saldo < $0.50 se considera liquidado)
  $tol = Get-Rows $con "SELECT COUNT(*) AS N FROM (SELECT d.IdDocumento, d.Importe - SUM(dc.PagoSaldo) AS Resto FROM DetalleDocumentos d INNER JOIN (DetalleCobros dc INNER JOIN Cobros c ON c.IdCobro = dc.IdCobro) ON dc.IdDocumento = d.IdDocumento WHERE c.Status = 'EMITIDO' GROUP BY d.IdDocumento, d.Importe) WHERE Resto > 0 AND Resto < 0.5"
  $r['tolerancia_050'] = [ordered]@{ regla = 'Saldo pendiente < $0.50 se trata como pagado'; fuente = 'DetalleSaldosX (>= 0.5)'; partidas_con_residuo_menor_050 = [int]$tol.Rows[0].N }

  $out[$cid] = $r
  $con.Close()
}
$report = $out | ConvertTo-Json -Depth 6
if ($Json) { [IO.File]::WriteAllText($Json, $report, [Text.Encoding]::UTF8) }
$report
