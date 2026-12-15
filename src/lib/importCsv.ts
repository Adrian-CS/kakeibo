/**
 * Importar movimientos desde un CSV de banco o de tarjeta.
 *
 * No es "el importador de SMBC": cada banco escribe las columnas a su manera y
 * ninguno publica el formato. Asi que esto lee un CSV cualquiera, propone que
 * columna es cada cosa y deja corregirlo; el mapeo se guarda con un nombre y
 * la proxima vez ya viene puesto.
 *
 * Nada de esto escribe en los datos: devuelve borradores para revisar.
 */
import type { AppData, Expense, ImportRule } from './types'
import { normalizeLabel } from './calc'
import { monthIdOf } from './defaults'

/* ------------------------------------------------------------------ *
 * Leer el archivo
 * ------------------------------------------------------------------ */

/**
 * Bytes -> texto. Los bancos japoneses escriben en Shift_JIS, no en UTF-8:
 * leido como UTF-8, "お引出し" sale como un reguero de interrogantes y el
 * resto del importador trabaja sobre basura sin enterarse.
 *
 * Se prueba UTF-8 en modo estricto y, si el archivo no lo es, se cae a
 * Shift_JIS. `TextDecoder` trae los dos de serie en el navegador, asi que no
 * hace falta ninguna dependencia.
 */
export function decodeCsv(bytes: Uint8Array): string {
  // BOM de UTF-8: entonces no hay nada que adivinar
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('shift_jis').decode(bytes)
  }
}

/** Los separadores que se prueban, en orden de preferencia. */
const DELIMITERS = [',', '\t', ';']

/**
 * Adivina el separador: el que parte las primeras lineas en el mismo numero
 * de campos, y en mas de uno. Un CSV japones con comas dentro de los importes
 * ("1,234") va entrecomillado, asi que se cuenta fuera de comillas.
 */
export function detectDelimiter(text: string): string {
  let best = ','
  let bestScore = -1
  for (const d of DELIMITERS) {
    const rows = parseCsv(text.split(/\r?\n/).slice(0, 10).join('\n'), d)
    const counts = rows.filter((r) => r.length > 0).map((r) => r.length)
    if (counts.length === 0) continue
    const columns = counts[0]
    if (columns < 2) continue
    // cuantas filas coinciden con la primera: un separador bueno las parte todas igual
    const same = counts.filter((n) => n === columns).length
    const score = same * 100 + columns
    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }
  return best
}

/**
 * CSV -> filas. Comillas dobles, comillas escapadas duplicandolas y saltos de
 * linea dentro de un campo entrecomillado, que es lo que manda el formato.
 * Las filas vacias se tiran.
 */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const d = delimiter ?? detectDelimiter(text)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let i = 0

  const endField = () => {
    row.push(field)
    field = ''
  }
  const endRow = () => {
    endField()
    if (row.some((c) => c.trim() !== '')) rows.push(row)
    row = []
  }

  while (i < text.length) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i += 1
        continue
      }
      field += c
      i += 1
      continue
    }
    if (c === '"') {
      quoted = true
      i += 1
      continue
    }
    if (c === d) {
      endField()
      i += 1
      continue
    }
    if (c === '\r') {
      i += 1
      continue
    }
    if (c === '\n') {
      endRow()
      i += 1
      continue
    }
    field += c
    i += 1
  }
  if (field !== '' || row.length > 0) endRow()
  return rows
}

/* ------------------------------------------------------------------ *
 * Leer una celda
 * ------------------------------------------------------------------ */

/**
 * Ancho completo -> ancho normal. No solo los digitos: un extracto japones
 * escribe tambien la barra de la fecha, la coma de los millares y el nombre
 * del cajero en ancho completo ("２０２６／１２／０１", "ＡＴＭ"), y leidos tal
 * cual no se reconocen ni como fecha ni como numero ni como efectivo.
 *
 * Cubre el bloque ASCII de ancho completo entero (！ a ～) y el espacio
 * ideografico. No toca kana ni kanji: eso es texto, no puntuacion.
 */
export function toHalfWidth(s: string): string {
  return s
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
}

/**
 * Fecha de una celda -> 'YYYY-MM-DD', o null si no se reconoce.
 *
 * Se aceptan las formas que de verdad salen de un banco: 2026/11/29,
 * 2026-11-29, 20261129, 26/11/29 y 2026年11月29日. Nada de adivinar si
 * 03/04 es marzo o abril: sin ano de cuatro cifras o sin separadores claros
 * se devuelve null y que lo diga el usuario.
 */
export function parseCsvDate(raw: string): string | null {
  const s = toHalfWidth(raw).trim()
  if (!s) return null

  const build = (y: number, m: number, d: number): string | null => {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null
    const year = y < 100 ? 2000 + y : y
    if (year < 1980 || year > 2200) return null
    // que la fecha exista de verdad: 2026-02-31 no es una fecha
    const probe = new Date(Date.UTC(year, m - 1, d))
    if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null
    return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }

  const jp = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/.exec(s)
  if (jp) return build(Number(jp[1]), Number(jp[2]), Number(jp[3]))

  const sep = /^(\d{2,4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?$/.exec(s)
  if (sep) return build(Number(sep[1]), Number(sep[2]), Number(sep[3]))

  const plain = /^(\d{4})(\d{2})(\d{2})$/.exec(s)
  if (plain) return build(Number(plain[1]), Number(plain[2]), Number(plain[3]))

  return null
}

/**
 * Importe de una celda -> numero, o null si la celda no lleva importe.
 *
 * Quita el yen, los separadores de millar y los espacios, y entiende las tres
 * formas de escribir un negativo que se ven en un extracto: el menos de
 * siempre, los triangulos japoneses (△ y ▲) y los parentesis.
 *
 * Una celda vacia devuelve null, no 0: en un extracto con columnas separadas
 * de entradas y salidas, "vacio" significa "esta fila no es de esta columna",
 * que no es lo mismo que un movimiento de cero yenes.
 */
export function parseCsvAmount(raw: string): number | null {
  let s = toHalfWidth(raw).trim()
  if (!s) return null

  let negative = false
  if (/^[(（].*[)）]$/.test(s)) {
    negative = true
    s = s.slice(1, -1)
  }
  s = s.replace(/[¥￥円]/g, '').replace(/[,、\s]/g, '')
  if (/^[-−ー△▲]/.test(s)) {
    negative = true
    s = s.slice(1)
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return negative ? -n : n
}

/* ------------------------------------------------------------------ *
 * Adivinar las columnas
 * ------------------------------------------------------------------ */

export interface CsvMapping {
  /** fila de cabeceras, 0-based; -1 si el archivo no tiene cabecera */
  headerRow: number
  /** columna de la fecha */
  date: number
  /** columna del concepto */
  label: number
  /** columna unica con el importe con signo (salidas en negativo) */
  amount: number | null
  /** o dos columnas separadas: lo que sale y lo que entra */
  amountOut: number | null
  amountIn: number | null
}

const HEADER_DATE = ['年月日', '日付', 'お取引日', '取引日', 'ご利用日', 'date', 'fecha']
const HEADER_LABEL = [
  'お取引内容',
  '取引内容',
  'お取扱内容',
  'ご利用先',
  'ご利用店名',
  '摘要',
  '内容',
  'description',
  'concepto',
]
const HEADER_OUT = ['お引出し', 'お引出', '引出', 'お支払金額', '支払金額', 'withdrawal', 'debit']
const HEADER_IN = ['お預入れ', 'お預入', '預入', 'お受取金額', '入金', 'deposit', 'credit']
const HEADER_AMOUNT = ['金額', 'ご利用金額', '取引金額', 'amount', 'importe']

const has = (cell: string, words: string[]) => {
  const c = normalizeLabel(cell).replace(/\s/g, '')
  return words.some((w) => c.includes(normalizeLabel(w).replace(/\s/g, '')))
}

/**
 * Propone que columna es cada cosa.
 *
 * Primero por el nombre de la cabecera, que es lo fiable. Si el archivo no
 * trae cabecera reconocible, se mira el contenido: la columna donde casi todo
 * se lee como fecha es la fecha, la columna donde casi todo se lee como
 * numero es el importe, y de las que quedan, la que mas texto distinto tiene
 * es el concepto.
 *
 * Devuelve null si no se encuentra al menos fecha e importe: sin esas dos no
 * hay nada que importar y es mejor decirlo que inventar columnas.
 */
export function guessMapping(rows: string[][]): CsvMapping | null {
  if (rows.length === 0) return null
  const width = Math.max(...rows.map((r) => r.length))
  if (width < 2) return null

  // la cabecera es la primera fila cuyas celdas no se leen como datos
  let headerRow = -1
  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const r = rows[i]
    const looksLikeData = r.some((c) => parseCsvDate(c) !== null)
    if (!looksLikeData && r.some((c) => c.trim() !== '')) {
      headerRow = i
      break
    }
    if (looksLikeData) break
  }

  let date: number | null = null
  let label: number | null = null
  let amount: number | null = null
  let amountOut: number | null = null
  let amountIn: number | null = null

  if (headerRow >= 0) {
    const head = rows[headerRow]
    for (let c = 0; c < head.length; c++) {
      const cell = head[c] ?? ''
      if (date === null && has(cell, HEADER_DATE)) date = c
      else if (label === null && has(cell, HEADER_LABEL)) label = c
      else if (amountOut === null && has(cell, HEADER_OUT)) amountOut = c
      else if (amountIn === null && has(cell, HEADER_IN)) amountIn = c
      else if (amount === null && has(cell, HEADER_AMOUNT)) amount = c
    }
  }

  const body = rows.slice(headerRow + 1)
  const ratio = (c: number, ok: (cell: string) => boolean) => {
    const cells = body.map((r) => r[c] ?? '').filter((x) => x.trim() !== '')
    if (cells.length === 0) return 0
    return cells.filter(ok).length / cells.length
  }

  if (date === null) {
    let bestScore = 0
    for (let c = 0; c < width; c++) {
      const score = ratio(c, (x) => parseCsvDate(x) !== null)
      if (score > 0.8 && score > bestScore) {
        bestScore = score
        date = c
      }
    }
  }

  if (amount === null && amountOut === null) {
    let bestScore = 0
    for (let c = 0; c < width; c++) {
      if (c === date) continue
      const score = ratio(c, (x) => parseCsvAmount(x) !== null)
      if (score > 0.8 && score > bestScore) {
        bestScore = score
        amount = c
      }
    }
  }

  if (label === null) {
    let bestCount = 0
    for (let c = 0; c < width; c++) {
      if (c === date || c === amount || c === amountOut || c === amountIn) continue
      // texto de verdad, no numeros: la columna con mas valores distintos
      const text = body.map((r) => (r[c] ?? '').trim()).filter((x) => x !== '' && parseCsvAmount(x) === null)
      const distinct = new Set(text).size
      if (distinct > bestCount) {
        bestCount = distinct
        label = c
      }
    }
  }

  if (date === null || (amount === null && amountOut === null && amountIn === null)) return null
  return { headerRow, date, label: label ?? -1, amount, amountOut, amountIn }
}

/* ------------------------------------------------------------------ *
 * De filas a borradores
 * ------------------------------------------------------------------ */

/** Por que una fila viene marcada para no importarse. */
export type SkipReason =
  /** entra dinero: los ingresos del mes se llevan aparte, no son un gasto */
  | 'income'
  /** retirada de efectivo o cajero */
  | 'cash'
  /** traspaso entre cuentas propias: el dinero no se gasta, cambia de sitio */
  | 'transfer'
  /** ya hay un apunte igual ese mes */
  | 'duplicate'
  /** se dijo de este concepto que no se trajera nunca */
  | 'rule'

export interface DraftRow {
  /** numero de fila en el archivo, 1-based, para poder senalarla */
  line: number
  /** 'YYYY-MM-DD' */
  date: string
  monthId: string
  day: number
  /** el concepto tal cual lo escribe el banco */
  rawLabel: string
  /** el concepto que se guardaria (una regla aprendida puede cambiarlo) */
  label: string
  /** siempre positivo: lo que se gasta */
  amountJpy: number
  categoryId: string | null
  include: boolean
  reason: SkipReason | null
}

/**
 * "atm" y "cd" (cash dispenser) solo valen como palabra suelta. Buscandolas
 * dentro del texto, MCDONALDS lleva "cd" en medio y se iria fuera como si
 * fuera una retirada de cajero. En japones no hay espacios entre palabras,
 * asi que esas si se buscan dentro.
 */
const CASH_TOKENS = ['atm', 'cd']
const CASH_WORDS = ['現金', 'お引出し', 'ご出金', 'カード引出', 'キャッシング']

/**
 * Cuando sacas del cajero con la tarjeta del banco, SMBC no escribe nada mas:
 * el concepto es "カード" y punto, sin el numero de operacion que llevan las
 * compras.
 *
 * La del dia de cobro suele ser el alquiler y los fijos, que ya van aparte,
 * asi que importarla los contaria dos veces. Pero no siempre: hay retiradas
 * que son dinero para otra cosa, y ese si es gasto. Por eso la fila se marca
 * y se enseña con su motivo en vez de tirarla, y la decision la toma quien
 * sabe para que era.
 *
 * Tiene que ser el concepto ENTERO, no una parte: "ポケモンカード" o
 * "カードゲーム" son compras de verdad, y buscando "カード" dentro del texto
 * se irian fuera sin motivo.
 */
const CASH_EXACT = ['カード', 'ｶｰﾄﾞ']

// 振込 (transferencia) no es lo mismo que 振替 (domiciliacion), y los dos
// mueven dinero sin que sea un gasto del dia a dia
const TRANSFER_WORDS = ['振替', '口座振替', 'ふりかえ', '振込', 'traspaso', 'transfer']

/**
 * Por que no deberia importarse una fila, o null si es un gasto normal.
 *
 * Lo del dinero que entra se decide por el signo y no por palabras: funciona
 * igual en cualquier banco y en cualquier idioma. La nomina, una devolucion o
 * un ingreso son todos lo mismo para esto, y ninguno es un gasto.
 *
 * Lo del efectivo si va por palabras, porque un extracto no distingue "saque
 * 100.000 del cajero" de "pague 100.000 con tarjeta". Se marca para no
 * importarse porque ese dinero ya se apunta a mano al gastarlo; si no fuera
 * asi, se contaria dos veces.
 */
export function classifyRow(label: string, amountJpy: number): SkipReason | null {
  if (amountJpy >= 0) return 'income'
  const l = normalizeLabel(toHalfWidth(label))
  // lo que no sea letra o cifra separa palabras, tambien el japones pegado
  const tokens = l.split(/[^a-z0-9]+/)
  if (CASH_EXACT.includes(l)) return 'cash'
  if (CASH_TOKENS.some((w) => tokens.includes(w))) return 'cash'
  if (CASH_WORDS.some((w) => l.includes(normalizeLabel(w)))) return 'cash'
  if (TRANSFER_WORDS.some((w) => l.includes(normalizeLabel(w)))) return 'transfer'
  return null
}

/**
 * Quita el numero de operacion que algunos bancos pegan delante del concepto.
 *
 * SMBC escribe "V526216 ベイシア" (con espacio ancho): la V con seis cifras es el numero de esa
 * operacion concreta, distinto en cada linea. Sin quitarlo, el mismo
 * supermercado es un nombre nuevo cada vez, y entonces nada de lo que
 * aprendas sirve para el mes siguiente ni se pueden agrupar los gastos por
 * sitio, que es justo para lo que se importa.
 *
 * Solo se quita si va delante, es letra(s) y cifras pegadas, y despues hay un
 * espacio: un comercio que se llame asi de verdad no existe, y lo que venga
 * detras se respeta tal cual.
 */
export function stripBankRef(rawLabel: string): string {
  return rawLabel.replace(/^[A-Za-z]{1,2}\d{4,10}[\s\u3000]+/, '').trim()
}

/**
 * La clave con la que se recuerda un concepto del banco.
 *
 * Pasa por ancho normal antes de normalizar porque el mismo comercio sale
 * ＳＥＩＹＵ en el extracto del banco y SEIYU en el de la tarjeta: son el
 * mismo sitio, y una sola regla deberia valer para los dos. Y sin el numero
 * de operacion, que si no cada linea tendria su propia clave.
 */
export function ruleKey(rawLabel: string): string {
  return normalizeLabel(toHalfWidth(stripBankRef(rawLabel)))
}

/** La regla aprendida que le toca a este concepto, si hay alguna. */
export function matchRule(rules: ImportRule[], rawLabel: string): ImportRule | null {
  const key = ruleKey(rawLabel)
  if (!key) return null
  return rules.find((r) => r.key === key) ?? null
}

/**
 * Convierte las filas del archivo en borradores, ya clasificados y con la
 * categoria puesta cuando se sabe cual es.
 *
 * Las filas que no tienen fecha o no tienen importe se tiran sin mas: en un
 * extracto son los totales del pie y las lineas de separacion.
 */
export function rowsToDrafts(
  rows: string[][],
  mapping: CsvMapping,
  rules: ImportRule[] = [],
): DraftRow[] {
  const out: DraftRow[] = []
  const body = rows.slice(mapping.headerRow + 1)

  body.forEach((r, i) => {
    const date = parseCsvDate(r[mapping.date] ?? '')
    if (!date) return

    // el importe sale de una columna con signo, o de las dos del extracto
    let amount: number | null = null
    if (mapping.amount !== null) {
      amount = parseCsvAmount(r[mapping.amount] ?? '')
    } else {
      const out_ = mapping.amountOut !== null ? parseCsvAmount(r[mapping.amountOut] ?? '') : null
      const in_ = mapping.amountIn !== null ? parseCsvAmount(r[mapping.amountIn] ?? '') : null
      // lo que sale se guarda en negativo, como en la columna unica
      if (out_ !== null) amount = -Math.abs(out_)
      else if (in_ !== null) amount = Math.abs(in_)
    }
    if (amount === null || amount === 0) return

    const rawLabel = (mapping.label >= 0 ? (r[mapping.label] ?? '') : '').trim()
    const rule = matchRule(rules, rawLabel)
    const reason = rule?.skip ? 'rule' : classifyRow(rawLabel, amount)

    out.push({
      line: mapping.headerRow + 1 + i + 1,
      date,
      monthId: date.slice(0, 7),
      day: Number(date.slice(8, 10)),
      rawLabel,
      label: rule?.label ?? stripBankRef(rawLabel),
      amountJpy: Math.abs(amount),
      categoryId: rule?.categoryId ?? null,
      include: reason === null,
      reason,
    })
  })

  return out
}

/**
 * Marca los borradores que ya estan apuntados: mismo mes, mismo importe y
 * mismo concepto (comparado como lo compara el resto de la app), y si los dos
 * tienen dia, el mismo dia.
 *
 * Reimportar el mismo mes es lo normal -te bajas el extracto otra vez porque
 * han entrado tres movimientos nuevos- y duplicar el mes entero por eso seria
 * peor que no tener importador.
 */
export function markDuplicates(data: AppData, drafts: DraftRow[]): DraftRow[] {
  const seen = new Map<string, Expense[]>()
  for (const e of data.expenses) {
    const key = `${e.monthId}|${e.amount}`
    const list = seen.get(key)
    if (list) list.push(e)
    else seen.set(key, [e])
  }

  return drafts.map((d) => {
    if (d.reason !== null) return d
    const candidates = seen.get(`${d.monthId}|${d.amountJpy}`) ?? []
    const dup = candidates.some(
      (e) =>
        normalizeLabel(e.label) === normalizeLabel(d.label) &&
        (e.day == null || e.day === d.day),
    )
    return dup ? { ...d, include: false, reason: 'duplicate' } : d
  })
}

/**
 * Propone una categoria para un concepto, mirando lo que ya se ha apuntado.
 *
 * Casa por trozos en los dos sentidos: un extracto que dice "SEIYU MINAMI"
 * encuentra el "Seiyu" del historial, y al reves. De las categorias que
 * aparecen, gana la mas usada; con empate, ninguna, porque proponer una a
 * cara o cruz es peor que dejarlo en blanco.
 */
export function suggestCategoryId(data: AppData, rawLabel: string): string | null {
  const key = normalizeLabel(toHalfWidth(stripBankRef(rawLabel)))
  // con menos de tres letras casaria con medio historial: "ab" esta dentro de
  // cualquier cosa, y proponer por eso es peor que no proponer
  if (key.length < 3) return null

  const counts = new Map<string, number>()
  for (const e of data.expenses) {
    const k = normalizeLabel(toHalfWidth(e.label))
    if (k.length < 3) continue
    if (!k.includes(key) && !key.includes(k)) continue
    counts.set(e.categoryId, (counts.get(e.categoryId) ?? 0) + 1)
  }
  if (counts.size === 0) return null

  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1])
  if (sorted.length > 1 && sorted[0][1] === sorted[1][1]) return null
  return sorted[0][0]
}

/** Los borradores que de verdad se guardarian, ya con categoria. */
export function draftsToExpenses(drafts: DraftRow[], now: string): Expense[] {
  return drafts
    .filter((d) => d.include && d.categoryId)
    .map((d) => ({
      id: `csv-${d.monthId}-${d.day}-${d.amountJpy}-${ruleKey(d.rawLabel).slice(0, 24)}-${d.line}`,
      monthId: d.monthId,
      categoryId: d.categoryId!,
      label: d.label.trim() || d.rawLabel.trim(),
      amount: d.amountJpy,
      day: d.day,
      kind: 'normal' as const,
      updatedAt: now,
    }))
}

/** Un resumen corto de lo que trae el archivo, para la pantalla de revision. */
export interface DraftSummary {
  total: number
  include: number
  totalJpy: number
  skipped: Record<SkipReason, number>
  /** cuantos de los que entran todavia no tienen categoria */
  needCategory: number
  months: string[]
}

export function summarize(drafts: DraftRow[]): DraftSummary {
  const skipped: Record<SkipReason, number> = {
    income: 0,
    cash: 0,
    transfer: 0,
    duplicate: 0,
    rule: 0,
  }
  let include = 0
  let totalJpy = 0
  let needCategory = 0
  const months = new Set<string>()
  for (const d of drafts) {
    if (d.reason) skipped[d.reason] += 1
    if (d.include) {
      include += 1
      totalJpy += d.amountJpy
      months.add(d.monthId)
      if (!d.categoryId) needCategory += 1
    }
  }
  return {
    total: drafts.length,
    include,
    totalJpy,
    skipped,
    needCategory,
    months: [...months].sort(),
  }
}

/** Los meses futuros no se importan: serian gasto que todavia no ha pasado. */
export function dropFutureMonths(drafts: DraftRow[], today = new Date()): DraftRow[] {
  const current = monthIdOf(today)
  return drafts.filter((d) => d.monthId <= current)
}
