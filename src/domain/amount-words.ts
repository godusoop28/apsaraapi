/**
 * Importes con letra en español de México (dominio compartido, determinista, sin servicios externos).
 * Trabaja SIEMPRE con centavos enteros: el número y su texto salen del mismo entero, así no pueden diferir.
 *   150_250_75 → «ciento cincuenta mil doscientos cincuenta pesos» + «75»
 *   amountInWords(2_101) → «VEINTIÚN PESOS 01/100 M.N.»
 * Rango admitido: de $0.00 a $999,999,999,999.99.
 */

const UNITS = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro", "veinticinco", "veintiséis", "veintisiete", "veintiocho", "veintinueve"];
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];

export const MAX_WORDS_CENTS = 99_999_999_999_999;

/** 0–99. `apocope`: «un»/«veintiún» cuando la cifra precede a un sustantivo (mil, millones, pesos). */
function below100(n: number, apocope: boolean): string {
  if (n < 30) {
    if (apocope && n === 1) return "un";
    if (apocope && n === 21) return "veintiún";
    return UNITS[n];
  }
  const u = n % 10;
  const t = TENS[Math.floor(n / 10)];
  if (!u) return t;
  return `${t} y ${u === 1 && apocope ? "un" : UNITS[u]}`;
}

function below1000(n: number, apocope: boolean): string {
  if (n === 100) return "cien";
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? HUNDREDS[h] : "", r ? below100(r, apocope) : ""].filter(Boolean).join(" ");
}

function below1M(n: number, apocope: boolean): string {
  const th = Math.floor(n / 1000);
  const r = n % 1000;
  const thousands = th === 0 ? "" : th === 1 ? "mil" : `${below1000(th, true)} mil`;
  return [thousands, r ? below1000(r, apocope) : ""].filter(Boolean).join(" ");
}

/** Entero en palabras (0 – 999,999,999,999). Con `apocope` termina en «un»/«veintiún» (antes de «pesos»). */
export function integerWords(n: number, apocope = false): string {
  if (!Number.isSafeInteger(n) || n < 0 || n > 999_999_999_999) throw new RangeError("Importe fuera del rango admitido");
  if (n === 0) return "cero";
  const millions = Math.floor(n / 1_000_000);
  const rest = n % 1_000_000;
  const m = millions === 0 ? "" : millions === 1 ? "un millón" : `${below1M(millions, true)} millones`;
  return [m, rest ? below1M(rest, apocope) : ""].filter(Boolean).join(" ");
}

function split(cents: number): { pesos: number; cc: string } {
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_WORDS_CENTS) throw new RangeError("Importe fuera del rango admitido");
  return { pesos: Math.floor(cents / 100), cc: String(cents % 100).padStart(2, "0") };
}

/** «cien mil pesos», «un peso», «un millón de pesos» (en minúsculas, como el CardText de Word). */
export function pesosPhrase(cents: number): string {
  const { pesos } = split(cents);
  const words = integerWords(pesos, true);
  if (pesos === 1) return `${words} peso`;
  if (pesos > 0 && pesos % 1_000_000 === 0) return `${words} de pesos`;
  return `${words} pesos`;
}

/** Los dos dígitos de centavos: «05». */
export function centsDigits(cents: number): string {
  return split(cents).cc;
}

/** Texto completo: «CIENTO CINCUENTA MIL DOSCIENTOS CINCUENTA PESOS 75/100 M.N.» */
export function amountInWords(cents: number): string {
  return `${pesosPhrase(cents).toUpperCase()} ${centsDigits(cents)}/100 M.N.`;
}
