import { describe, expect, it } from 'vitest'
import {
  classifyRow,
  decodeCsv,
  detectDelimiter,
  draftsToExpenses,
  dropFutureMonths,
  guessMapping,
  markDuplicates,
  matchRule,
  toHalfWidth,
  parseCsv,
  parseCsvAmount,
  parseCsvDate,
  rowsToDrafts,
  ruleKey,
  stripBankRef,
  suggestCategoryId,
  summarize,
  type CsvMapping,
} from './importCsv'
import { emptyData } from './defaults'
import type { AppData, Expense } from './types'

const today = new Date('2026-12-15T09:00:00')

/** Un extracto con la forma del de un banco japones. */
const BANCO = [
  '年月日,お引出し,お預入れ,お取扱内容,残高',
  '2026/12/01,"80,000",,ＡＴＭ,"2,274,969"',
  '2026/12/03,"4,300",,ラーメン一蘭,"2,270,669"',
  '2026/12/05,"12,480",,ＳＥＩＹＵ　ＭＩＮＡＭＩ,"2,258,189"',
  '2026/12/25,,"300,000",給与　カ）カブシキガイシャ,"2,558,189"',
].join('\r\n')

describe('leer el archivo', () => {
  it('Shift_JIS se lee bien, y como UTF-8 no', () => {
    // 「お引出し」 en Shift_JIS
    const bytes = new Uint8Array([0x82, 0xa8, 0x88, 0xf8, 0x8f, 0x6f, 0x82, 0xb5])
    expect(decodeCsv(bytes)).toBe('お引出し')
    // la prueba de que hacia falta: en UTF-8 esos bytes no significan nada
    expect(new TextDecoder('utf-8').decode(bytes)).not.toBe('お引出し')
  })

  it('UTF-8 se lee bien, con BOM y sin el', () => {
    const utf8 = new TextEncoder().encode('年月日,金額')
    expect(decodeCsv(utf8)).toBe('年月日,金額')
    const conBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])
    expect(decodeCsv(conBom)).toBe('年月日,金額')
  })

  it('separa campos entrecomillados, con comas y saltos de linea dentro', () => {
    const text = 'a,"1,234",c\r\n"con ""comillas""","dos\nlineas",z'
    expect(parseCsv(text, ',')).toEqual([
      ['a', '1,234', 'c'],
      ['con "comillas"', 'dos\nlineas', 'z'],
    ])
  })

  it('tira las filas vacias', () => {
    expect(parseCsv('a,b\n\n,\nc,d\n', ',')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
  })

  it('adivina el separador', () => {
    expect(detectDelimiter(BANCO)).toBe(',')
    expect(detectDelimiter('a\tb\tc\n1\t2\t3')).toBe('\t')
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';')
    // una coma suelta dentro de un importe entrecomillado no convierte el
    // archivo en un CSV de comas
    expect(detectDelimiter('a\tb\n"1,234"\t2')).toBe('\t')
  })
})

describe('leer una celda', () => {
  it('fechas en las formas que salen de un banco', () => {
    expect(parseCsvDate('2026/12/01')).toBe('2026-12-01')
    expect(parseCsvDate('2026-12-1')).toBe('2026-12-01')
    expect(parseCsvDate('20261201')).toBe('2026-12-01')
    expect(parseCsvDate('26/12/01')).toBe('2026-12-01')
    expect(parseCsvDate('2026年12月1日')).toBe('2026-12-01')
    expect(parseCsvDate('２０２６／１２／０１')).toBe('2026-12-01')
  })

  it('lo que no es una fecha no se inventa', () => {
    expect(parseCsvDate('')).toBeNull()
    expect(parseCsvDate('ＡＴＭ')).toBeNull()
    expect(parseCsvDate('12/01')).toBeNull() // sin ano no se sabe de que ano
    expect(parseCsvDate('2026/02/31')).toBeNull() // no existe
    expect(parseCsvDate('2026/13/01')).toBeNull()
  })

  it('importes con yen, millares, ancho completo y las tres formas de negativo', () => {
    expect(parseCsvAmount('4300')).toBe(4300)
    expect(parseCsvAmount('1,234')).toBe(1234)
    expect(parseCsvAmount('¥12,480')).toBe(12480)
    expect(parseCsvAmount('12,480円')).toBe(12480)
    expect(parseCsvAmount('１２，４８０')).toBe(12480)
    expect(parseCsvAmount('-4300')).toBe(-4300)
    expect(parseCsvAmount('△4,300')).toBe(-4300)
    expect(parseCsvAmount('▲4,300')).toBe(-4300)
    expect(parseCsvAmount('(4,300)')).toBe(-4300)
  })

  it('una celda vacia no es cero: es "esta columna no va aqui"', () => {
    expect(parseCsvAmount('')).toBeNull()
    expect(parseCsvAmount('   ')).toBeNull()
    expect(parseCsvAmount('ＡＴＭ')).toBeNull()
    expect(parseCsvAmount('0')).toBe(0)
  })

  it('toHalfWidth normaliza digitos, puntuacion y el espacio ideografico', () => {
    expect(toHalfWidth('１２３')).toBe('123')
    expect(toHalfWidth('２０２６／１２／０１')).toBe('2026/12/01')
    expect(toHalfWidth('ＡＴＭ')).toBe('ATM')
    expect(toHalfWidth('ＳＥＩＹＵ　ＭＩＮＡＭＩ')).toBe('SEIYU MINAMI')
    // kana y kanji no se tocan: eso es texto, no puntuacion
    expect(toHalfWidth('ラーメン一蘭')).toBe('ラーメン一蘭')
  })
})

describe('adivinar las columnas', () => {
  it('por el nombre de la cabecera, con salidas y entradas separadas', () => {
    const m = guessMapping(parseCsv(BANCO))!
    expect(m).toEqual({
      headerRow: 0,
      date: 0,
      amountOut: 1,
      amountIn: 2,
      label: 3,
      amount: null,
    })
  })

  it('una tarjeta, con una sola columna de importe', () => {
    const csv = ['ご利用日,ご利用先,ご利用金額', '2026/12/02,Amazon,"3,980"'].join('\n')
    const m = guessMapping(parseCsv(csv))!
    expect(m.date).toBe(0)
    expect(m.label).toBe(1)
    expect(m.amount).toBe(2)
    expect(m.amountOut).toBeNull()
  })

  it('sin cabecera reconocible, por el contenido', () => {
    const csv = ['2026/12/01,Seiyu,-12480', '2026/12/02,Ramen,-4300', '2026/12/03,Lawson,-890'].join(
      '\n',
    )
    const m = guessMapping(parseCsv(csv))!
    expect(m.headerRow).toBe(-1)
    expect(m.date).toBe(0)
    expect(m.label).toBe(1)
    expect(m.amount).toBe(2)
  })

  it('sin fecha o sin importe no hay nada que importar', () => {
    expect(guessMapping(parseCsv('a,b\nhola,adios'))).toBeNull()
    expect(guessMapping([])).toBeNull()
  })
})

describe('clasificar una fila', () => {
  it('lo que entra no es un gasto, se mire el idioma que se mire', () => {
    expect(classifyRow('給与　カ）カブシキガイシャ', 300000)).toBe('income')
    expect(classifyRow('Nomina', 300000)).toBe('income')
    expect(classifyRow('cualquier cosa', 1)).toBe('income')
  })

  it('el cajero se marca aparte: ese dinero ya se apunta al gastarlo', () => {
    expect(classifyRow('ＡＴＭ', -80000)).toBe('cash')
    expect(classifyRow('ATM 引出', -80000)).toBe('cash')
    expect(classifyRow('現金お引出し', -80000)).toBe('cash')
  })

  it('un traspaso no es gasto: el dinero cambia de sitio', () => {
    expect(classifyRow('口座振替', -50000)).toBe('transfer')
  })

  it('una compra normal entra', () => {
    expect(classifyRow('ＳＥＩＹＵ　ＭＩＮＡＭＩ', -12480)).toBeNull()
  })
})

describe('cajero: la palabra suelta, no dentro de otra', () => {
  it('reconoce el cajero como lo escribe el banco', () => {
    expect(classifyRow('ＡＴＭ', -80000)).toBe('cash')
    expect(classifyRow('ATM 引出', -80000)).toBe('cash')
    expect(classifyRow('CD引出', -50000)).toBe('cash')
    expect(classifyRow('カード引出', -50000)).toBe('cash')
  })

  it('"カード" a secas es la retirada del cajero, no una compra', () => {
    // SMBC escribe solo eso cuando sacas con la tarjeta del banco
    expect(classifyRow('カード', -72000)).toBe('cash')
    expect(classifyRow('ｶｰﾄﾞ', -40000)).toBe('cash')
  })

  it('pero una compra que lleve カード dentro sigue siendo una compra', () => {
    expect(classifyRow('ポケモンカード', -550)).toBeNull()
    expect(classifyRow('カードゲームショップ', -3200)).toBeNull()
    expect(classifyRow('クレジットカードセンター', -1200)).toBeNull()
  })

  it('no se lleva por delante comercios que llevan esas letras dentro', () => {
    // "mcdonalds" lleva "cd" en medio: es una hamburguesa, no un cajero
    expect(classifyRow('MCDONALDS', -1510)).toBeNull()
    expect(classifyRow('MCDONALD\u2019S SHINJUKU', -1510)).toBeNull()
    expect(classifyRow('ATMOSPHERE CAFE', -900)).toBeNull()
    expect(classifyRow('BEISIA', -770)).toBeNull()
  })
})

describe('de filas a borradores', () => {
  const rows = parseCsv(BANCO)
  const mapping = guessMapping(rows)!

  it('separa lo que entra de lo que sale y pone el mes y el dia', () => {
    const drafts = rowsToDrafts(rows, mapping)
    expect(drafts.map((d) => [d.date, d.amountJpy, d.include, d.reason])).toEqual([
      ['2026-12-01', 80000, false, 'cash'],
      ['2026-12-03', 4300, true, null],
      ['2026-12-05', 12480, true, null],
      ['2026-12-25', 300000, false, 'income'],
    ])
    expect(drafts[1].monthId).toBe('2026-12')
    expect(drafts[1].day).toBe(3)
  })

  it('la gran retirada del mes no se importa: el alquiler ya va aparte', () => {
    // es el caso de verdad: una sola salida grande de efectivo al mes que es
    // alquiler y luz, que la app ya lleva como fijos. Importarla la contaria
    // dos veces
    const drafts = rowsToDrafts(rows, mapping)
    const atm = drafts.find((d) => d.rawLabel === 'ＡＴＭ')!
    expect(atm.include).toBe(false)
    expect(atm.reason).toBe('cash')
  })

  it('con una sola columna de importe, lo negativo es lo que se gasta', () => {
    const csv = ['日付,内容,金額', '2026/12/02,Amazon,-3980', '2026/12/03,Devolucion,1200'].join('\n')
    const r = parseCsv(csv)
    const drafts = rowsToDrafts(r, guessMapping(r)!)
    expect(drafts.map((d) => [d.rawLabel, d.amountJpy, d.reason])).toEqual([
      ['Amazon', 3980, null],
      ['Devolucion', 1200, 'income'],
    ])
  })

  it('las filas sin fecha o sin importe se tiran (totales y separadores)', () => {
    const csv = ['年月日,お引出し,お預入れ,お取扱内容', '2026/12/03,"4,300",,Ramen', ',,,合計', '合計,,,'].join('\n')
    const r = parseCsv(csv)
    expect(rowsToDrafts(r, guessMapping(r)!)).toHaveLength(1)
  })

  it('una regla aprendida pone nombre y categoria, y puede excluir', () => {
    const rules = [
      { key: ruleKey('ＳＥＩＹＵ　ＭＩＮＡＭＩ'), label: 'Seiyu', categoryId: 'groceries' },
      { key: ruleKey('ラーメン一蘭'), skip: true },
    ]
    const drafts = rowsToDrafts(rows, mapping, rules)
    const seiyu = drafts.find((d) => d.rawLabel === 'ＳＥＩＹＵ　ＭＩＮＡＭＩ')!
    expect(seiyu.label).toBe('Seiyu')
    expect(seiyu.categoryId).toBe('groceries')
    expect(seiyu.include).toBe(true)
    expect(drafts.find((d) => d.rawLabel === 'ラーメン一蘭')!.include).toBe(false)
  })

  it('una regla vale para el mismo sitio escrito ancho y estrecho', () => {
    const rules = [{ key: ruleKey('ＳＥＩＹＵ　ＭＩＮＡＭＩ'), categoryId: 'groceries' }]
    expect(matchRule(rules, 'Seiyu Minami')?.categoryId).toBe('groceries')
    expect(matchRule(rules, 'ＳＥＩＹＵ　ＭＩＮＡＭＩ')?.categoryId).toBe('groceries')
  })

  it('lo que se dijo de no traer nunca tiene su propio motivo, no "traspaso"', () => {
    const rules = [{ key: ruleKey('ラーメン一蘭'), skip: true }]
    const d = rowsToDrafts(rows, mapping, rules).find((x) => x.rawLabel === 'ラーメン一蘭')!
    expect(d.include).toBe(false)
    expect(d.reason).toBe('rule')
  })

  it('matchRule casa sin distinguir mayusculas ni espacios de sobra', () => {
    const rules = [{ key: ruleKey('Seiyu'), categoryId: 'groceries' }]
    expect(matchRule(rules, '  SEIYU ')?.categoryId).toBe('groceries')
    expect(matchRule(rules, 'otra cosa')).toBeNull()
  })
})

describe('extracto de SMBC tal y como lo da el banco', () => {
  // La forma es la del archivo que descarga SMBC: cabecera con 7 columnas,
  // dos para el importe, dias sin cero delante, cifras sin separador de
  // miles, y delante de cada concepto el numero de esa operacion.
  const SMBC = [
    '年月日,お引出し,お預入れ,お取り扱い内容,残高,メモ,ラベル',
    '2026/12/1,911,,"V526216\u3000ベイシア",173575,"",',
    '2026/12/2,556,,"V223169\u3000ベイシア",173019,"",',
    '2026/12/3,1129,,"V530980\u3000セイユウ",171890,"",',
    '2026/12/5,3665,,"V321564 TRIALSEIYU HIKARIGAOKATEN",168225,"",',
    '2026/12/22,40000,,"カード",128225,"",',
    '2026/12/25,,300000,"給料振込\u3000ｶ)ｳｲｽﾀｲﾙ",428225,"",',
  ].join('\r\n')

  const rows = parseCsv(SMBC)

  it('acierta las columnas aunque la cabecera diga お取り扱い内容', () => {
    expect(guessMapping(rows)).toEqual({
      headerRow: 0,
      date: 0,
      label: 3,
      amount: null,
      amountOut: 1,
      amountIn: 2,
    })
  })

  it('lee las lineas y deja fuera la nomina y la retirada del cajero', () => {
    const drafts = rowsToDrafts(rows, guessMapping(rows)!)
    expect(drafts).toHaveLength(6)
    expect(drafts.filter((d) => d.include)).toHaveLength(4)
    expect(drafts[0]).toMatchObject({ date: '2026-12-01', amountJpy: 911 })
    // la retirada gorda del mes: el alquiler y la luz ya van como coste fijo
    expect(drafts[4]).toMatchObject({ amountJpy: 40000, reason: 'cash', include: false })
    expect(drafts[5]).toMatchObject({ amountJpy: 300000, reason: 'income', include: false })
  })

  it('el numero de operacion no se guarda, asi el mismo sitio es el mismo sitio', () => {
    const drafts = rowsToDrafts(rows, guessMapping(rows)!)
    expect(drafts[0].label).toBe('ベイシア')
    expect(drafts[1].label).toBe('ベイシア')
    // lo que escribe el banco se conserva para poder senalar la linea
    expect(drafts[0].rawLabel).toBe('V526216\u3000ベイシア')
    // y las dos visitas comparten regla, que era el problema
    expect(ruleKey(drafts[0].rawLabel)).toBe(ruleKey(drafts[1].rawLabel))
  })

  it('una regla aprendida en una visita vale para la siguiente', () => {
    const rules = [{ key: ruleKey('V526216\u3000ベイシア'), categoryId: 'groceries' }]
    const drafts = rowsToDrafts(rows, guessMapping(rows)!, rules)
    expect(drafts[0].categoryId).toBe('groceries')
    expect(drafts[1].categoryId).toBe('groceries')
  })
})

describe('el numero de operacion de delante', () => {
  it('se quita cuando lo hay', () => {
    expect(stripBankRef('V526216\u3000ベイシア')).toBe('ベイシア')
    expect(stripBankRef('V364473 DOCOMOGORIYOURIYOUKIN')).toBe('DOCOMOGORIYOURIYOUKIN')
    expect(stripBankRef('AB12345678  Seiyu')).toBe('Seiyu')
  })

  it('no se toca lo que solo lo parece', () => {
    expect(stripBankRef('7 Eleven')).toBe('7 Eleven')
    expect(stripBankRef('V526216')).toBe('V526216')
    expect(stripBankRef('ベイシア V526216')).toBe('ベイシア V526216')
    expect(stripBankRef('Seiyu Minami')).toBe('Seiyu Minami')
    expect(stripBankRef('A1 Store')).toBe('A1 Store')
  })
})

describe('no duplicar', () => {
  const base = (): AppData => ({
    ...emptyData(today),
    expenses: [
      {
        id: 'e1',
        monthId: '2026-12',
        categoryId: 'eating_out',
        label: 'Ramen',
        amount: 4300,
        day: 3,
        kind: 'normal',
      },
    ] as Expense[],
  })

  const draft = (over: Partial<ReturnType<typeof mk>> = {}) => ({ ...mk(), ...over })
  function mk() {
    return {
      line: 2,
      date: '2026-12-03',
      monthId: '2026-12',
      day: 3,
      rawLabel: 'Ramen',
      label: 'Ramen',
      amountJpy: 4300,
      categoryId: 'eating_out',
      include: true,
      reason: null as null,
    }
  }

  it('mismo mes, mismo importe y mismo concepto ya apuntado', () => {
    const [d] = markDuplicates(base(), [draft()])
    expect(d.include).toBe(false)
    expect(d.reason).toBe('duplicate')
  })

  it('otro importe, otro dia u otro concepto no son duplicado', () => {
    expect(markDuplicates(base(), [draft({ amountJpy: 4301 })])[0].include).toBe(true)
    expect(markDuplicates(base(), [draft({ day: 4 })])[0].include).toBe(true)
    expect(markDuplicates(base(), [draft({ label: 'Udon' })])[0].include).toBe(true)
  })

  it('un apunte viejo sin dia tambien cuenta como duplicado', () => {
    const data = base()
    data.expenses = [{ ...data.expenses[0], day: undefined }]
    expect(markDuplicates(data, [draft()])[0].reason).toBe('duplicate')
  })

  it('no toca lo que ya estaba descartado por otra razon', () => {
    const [d] = markDuplicates(base(), [draft({ include: false, reason: 'cash' as never })])
    expect(d.reason).toBe('cash')
  })
})

describe('proponer categoria desde el historial', () => {
  const data: AppData = {
    ...emptyData(today),
    expenses: [
      { id: '1', monthId: '2026-11', categoryId: 'groceries', label: 'Seiyu', amount: 1, kind: 'normal' },
      { id: '2', monthId: '2026-11', categoryId: 'groceries', label: 'seiyu', amount: 1, kind: 'normal' },
      { id: '3', monthId: '2026-11', categoryId: 'eating_out', label: 'Ramen', amount: 1, kind: 'normal' },
    ] as Expense[],
  }

  it('casa por trozos en los dos sentidos', () => {
    expect(suggestCategoryId(data, 'SEIYU MINAMI')).toBe('groceries')
    expect(suggestCategoryId(data, 'Sei')).toBe('groceries')
    // pero con dos letras no: "se" esta dentro de medio historial
    expect(suggestCategoryId(data, 'se')).toBeNull()
    expect(suggestCategoryId(data, 'Ramen Ichiran')).toBe('eating_out')
  })

  it('con empate no se propone nada: media categoria es peor que ninguna', () => {
    const empatados: AppData = {
      ...data,
      expenses: [
        { id: '1', monthId: '2026-11', categoryId: 'groceries', label: 'lawson', amount: 1, kind: 'normal' },
        { id: '2', monthId: '2026-11', categoryId: 'eating_out', label: 'lawson', amount: 1, kind: 'normal' },
      ] as Expense[],
    }
    expect(suggestCategoryId(empatados, 'LAWSON')).toBeNull()
  })

  it('sin historial, o con un concepto de una letra, no se propone nada', () => {
    expect(suggestCategoryId(emptyData(today), 'Seiyu')).toBeNull()
    expect(suggestCategoryId(data, 'ab')).toBeNull()
  })
})

describe('guardar', () => {
  const rows = parseCsv(BANCO)
  const mapping: CsvMapping = guessMapping(rows)!

  it('solo se guarda lo marcado y con categoria', () => {
    const drafts = rowsToDrafts(rows, mapping).map((d) =>
      d.include ? { ...d, categoryId: 'groceries' } : d,
    )
    const out = draftsToExpenses(drafts, '2026-12-15T00:00:00.000Z')
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ monthId: '2026-12', day: 3, amount: 4300, kind: 'normal' })
    expect(out.every((e) => e.categoryId === 'groceries')).toBe(true)
  })

  it('sin categoria no se guarda, aunque este marcado', () => {
    const drafts = rowsToDrafts(rows, mapping).map((d) => ({ ...d, include: true }))
    expect(draftsToExpenses(drafts, 'x')).toHaveLength(0)
  })

  it('los meses futuros no entran: es gasto que todavia no ha pasado', () => {
    const csv = ['日付,内容,金額', '2026/12/02,Hoy,-100', '2027/03/02,Manana,-100'].join('\n')
    const r = parseCsv(csv)
    const drafts = dropFutureMonths(rowsToDrafts(r, guessMapping(r)!), today)
    expect(drafts.map((d) => d.monthId)).toEqual(['2026-12'])
  })

  it('el resumen cuenta lo que entra, lo que no y por que', () => {
    const s = summarize(rowsToDrafts(rows, mapping))
    expect(s.total).toBe(4)
    expect(s.include).toBe(2)
    expect(s.totalJpy).toBe(4300 + 12480)
    expect(s.skipped).toEqual({ income: 1, cash: 1, transfer: 0, duplicate: 0, rule: 0 })
    expect(s.needCategory).toBe(2)
    expect(s.months).toEqual(['2026-12'])
  })
})
