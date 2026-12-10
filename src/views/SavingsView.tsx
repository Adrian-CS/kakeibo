import { useMemo, useState } from 'react'
import { useStore } from '../state/store'
import {
  backtestForecast,
  extraordinaryCount,
  categoryLimitsJpy,
  computeStats,
  debtAccounts,
  debtTotalJpy,
  lastClosedMonthId,
  leakJpy,
  currentCycle,
  accountChangesBetween,
  cycleAccountGaps,
  daysFromCycleEnd,
  forecastIncomeJpy,
  mergeNetWorthMonthly,
  recurringCreditJpy,
  recurringOfMonth,
  referenceDayOfMonth,
  mergeSavingsBands,
  monthActualIncomeJpy,
  monthIncomeJpy,
  monthTotals,
  monthsOfRunway,
  netWorthMonthly,
  percentiles,
  projectSavings,
  projectSavingsBands,
  recentActiveAverageJpy,
  savingsGoal,
  savingsRate,
  snapshotDue,
  snapshotSeries,
  typicalIncomeJpy,
  snapshotTotals,
  sum,
  sumPercentiles,
  upcomingExpenses,
  withoutExtraordinary,
} from '../lib/calc'
import { combinedProjectSavings, combinedSnapshotSeries, combinedStats } from '../lib/householdCalc'
import { emptyData } from '../lib/defaults'
import { useHousehold, type HouseholdViewScope } from '../state/household'
import {
  fmtCompact,
  fmtDate,
  fmtJpy,
  fmtMoney,
  fmtMonth,
  fmtMonthAxis,
  fmtNumber,
  fmtPercent,
  parseAmount,
} from '../lib/format'
import { seriesVar } from '../lib/palette'
import {
  Button,
  Card,
  Collapsible,
  ConfirmButton,
  Field,
  Icon,
  IconButton,
  NumberInput,
  Segmented,
  Select,
  StatTile,
  TextInput,
  Toggle,
} from '../components/ui'
import { BandLines, DataTable, Lines, type LinePoint } from '../components/charts'
import { uid } from '../lib/id'
import type { Account, AppData, Snapshot } from '../lib/types'

/** Plazos de la tabla de escenarios: medio ano, un ano y dos anos. */
const HORIZONS = [6, 12, 24]
/** Cuantos meses de prevision se dibujan (los mismos que el plazo mas largo). */
const BAND_MONTHS = 24
/** cuanto puede alejarse del cierre la foto de un ciclo y seguir midiendolo */
const CYCLE_GAP_OK = 7

function todayIso(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function SnapshotCard({ snapshot }: { snapshot: Snapshot }) {
  const { dispatch, data, t } = useStore()
  const lang = data.settings.lang
  const fx = data.settings.defaultFxRate

  const patch = (p: Partial<Snapshot>) =>
    dispatch({ type: 'upsertSnapshot', snapshot: { ...snapshot, ...p } })

  const patchAccount = (id: string, p: Partial<Account>) =>
    patch({ accounts: snapshot.accounts.map((a) => (a.id === id ? { ...a, ...p } : a)) })

  const net = snapshot.accounts.reduce((acc, a) => {
    const jpy = a.currency === 'JPY' ? a.amount : fx > 0 ? a.amount / fx : 0
    return acc + (a.isDebt ? -jpy : jpy)
  }, 0)

  return (
    <Card
      title={fmtDate(snapshot.date, lang)}
      actions={
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tabular-nums text-ink">{fmtJpy(net, lang)}</span>
          <ConfirmButton
            confirmLabel={`${t('action.delete')}?`}
            onConfirm={() => dispatch({ type: 'deleteSnapshot', id: snapshot.id })}
          >
            <Icon name="trash" />
          </ConfirmButton>
        </div>
      }
    >
      <div className="mb-3 grid grid-cols-2 gap-3">
        <Field label={t('fields.date')}>
          <input
            type="date"
            value={snapshot.date}
            onChange={(e) => patch({ date: e.target.value })}
            className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-2 text-sm text-ink"
          />
        </Field>
        <Field label={t('fields.note')}>
          <TextInput value={snapshot.note ?? ''} onChange={(e) => patch({ note: e.target.value })} />
        </Field>
      </div>

      <ul className="space-y-1">
        {snapshot.accounts.map((a) => (
          // en movil el nombre va en su propia linea: con los campos a 16px
          // -los 14px de antes hacian que iOS ampliara la pagina al tocarlos-
          // una cuenta, su saldo de siete cifras, la moneda y dos botones no
          // caben en 390px sin recortar el nombre a cuatro letras
          <li
            key={a.id}
            className="grid grid-cols-[1fr_3.5rem_auto] items-center gap-1.5 sm:grid-cols-[1fr_7rem_3.5rem_auto]"
          >
            <TextInput
              value={a.name}
              placeholder={t('savings.account')}
              onChange={(e) => patchAccount(a.id, { name: e.target.value })}
              className="col-span-3 w-full min-w-0 sm:col-span-1"
            />
            <NumberInput
              value={a.amount}
              onChange={(e) => {
                const n = parseAmount(e.target.value)
                if (n !== null) patchAccount(a.id, { amount: n })
              }}
              className="w-full px-1.5"
            />
            <Select
              value={a.currency}
              ariaLabel={t('fields.currency')}
              onChange={(v) => patchAccount(a.id, { currency: v as Account['currency'] })}
              options={[
                { value: 'JPY', label: '¥' },
                { value: 'EUR', label: '€' },
              ]}
              className="w-full px-1.5 pr-5"
            />
            <span className="flex items-center gap-0.5">
              <label
                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[11px] hover:bg-surface-2"
                title={t('savings.isDebt')}
              >
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={!!a.isDebt}
                  onChange={(e) => patchAccount(a.id, { isDebt: e.target.checked })}
                  aria-label={`${t('savings.isDebt')}: ${a.name}`}
                />
                <span
                  aria-hidden="true"
                  className={`grid h-5 w-5 place-items-center rounded-md border text-[13px] font-semibold ${
                    a.isDebt
                      ? 'border-transparent bg-[var(--critical)] text-white'
                      : 'border-hairline text-muted'
                  }`}
                >
                  −
                </span>
              </label>
              <IconButton
                label={t('action.delete')}
                className="h-9 w-9"
                onClick={() => patch({ accounts: snapshot.accounts.filter((x) => x.id !== a.id) })}
              >
                <Icon name="trash" />
              </IconButton>
            </span>
          </li>
        ))}
      </ul>

      <Button
        size="sm"
        className="mt-2"
        onClick={() =>
          patch({
            accounts: [
              ...snapshot.accounts,
              { id: uid('a'), name: '', amount: 0, currency: 'JPY' as const },
            ],
          })
        }
      >
        <Icon name="plus" />
        {t('savings.account')}
      </Button>
    </Card>
  )
}

/**
 * Una fila de la tabla de escenarios. `muted` marca los dos techos (limite
 * total y topes por categoria): van en gris porque no son previsiones, sino
 * lo que pasaria gastando justo hasta el tope.
 */
function ScenarioRow({
  label,
  hint,
  values,
  muted,
}: {
  label: string
  hint?: string
  /** cifra corta para movil y entera para escritorio: en 390 px no caben tres columnas de siete cifras */
  values: { short: string; full: string }[]
  muted?: boolean
}) {
  return (
    <tr className="border-t border-hairline">
      <th
        scope="row"
        title={hint}
        className={`py-1.5 pr-2 text-left font-normal ${muted ? 'text-muted' : 'text-ink'}`}
      >
        {label}
      </th>
      {values.map((v, i) => (
        <td
          key={i}
          title={v.full}
          className={`py-1.5 pl-2 text-right whitespace-nowrap ${muted ? 'text-muted' : 'font-medium text-ink'}`}
        >
          <span className="sm:hidden">{v.short}</span>
          <span className="hidden sm:inline">{v.full}</span>
        </td>
      ))}
    </tr>
  )
}

export function SavingsView() {
  const { data, dispatch, t } = useStore()
  const household = useHousehold()
  const lang = data.settings.lang
  const cur = data.settings.secondaryCurrency
  const [tables, setTables] = useState(false)
  // deja mirar la prevision sin los extraordinarios: un vuelo o una deuda
  // saldada hinchan el "mes caro" y el modelo acaba dando por hecho que eso
  // pasa todos los meses
  const [excludeExtra, setExcludeExtra] = useState(false)
  const [scope, setScope] = useState<HouseholdViewScope>('mine')

  const links = data.settings.householdCategoryLinks
  const isTogether = scope === 'together'
  const isPartner = scope === 'partner'
  // "Juntos" combina los dos documentos con householdCalc.ts; "Pareja"
  // reutiliza tal cual las mismas funciones sobre el documento (de solo
  // lectura) de la pareja, igual que en Estadisticas.
  const source = isPartner ? (household.partnerData ?? emptyData()) : data
  const partnerMissing = isPartner && !household.partnerData
  // el mismo documento que todo lo demas, pero el que entra en la prevision
  // (percentiles, banda, escenarios, meta y examen del modelo). Lo medido
  // -patrimonio, tasa de ahorro, fuga, colchon- no se toca: son hechos, no
  // previsiones, y un interruptor no deberia poder cambiarlos
  const fcSource = useMemo(
    () => (excludeExtra ? withoutExtraordinary(source) : source),
    [excludeExtra, source],
  )

  const series = useMemo(
    () => (isTogether ? combinedSnapshotSeries(data, household.partnerData) : snapshotSeries(source)),
    [isTogether, data, household.partnerData, source],
  )
  const stats = useMemo(
    () =>
      isTogether
        ? combinedStats(data, household.partnerData, links, { lastMonths: 6 })
        : computeStats(source, { lastMonths: 6 }),
    [isTogether, data, household.partnerData, links, source],
  )
  const last = series.at(-1)
  const payday = data.settings.paydayOfMonth ?? 0
  const recentAverageJpy = useMemo(
    () => (isTogether ? null : recentActiveAverageJpy(fcSource, 6)),
    [isTogether, fcSource],
  )
  // los documentos que entran en las cifras de arriba: en "Juntos", el mio y
  // el de mi pareja (cada uno con sus ingresos, su gasto y su tipo de cambio,
  // como hace householdCalc); en el resto, solo el que se esta mirando
  const sides = useMemo<AppData[]>(
    () =>
      isTogether
        ? [data, household.partnerData].filter((d): d is AppData => !!d)
        : [source],
    [isTogether, data, household.partnerData, source],
  )
  const fcSides = useMemo(
    () => (excludeExtra ? sides.map(withoutExtraordinary) : sides),
    [excludeExtra, sides],
  )
  /** cuantos extraordinarios se estan dejando fuera ahora mismo */
  const extraCount = useMemo(() => sum(sides.map(extraordinaryCount)), [sides])
  // mes de referencia de "tasa de ahorro" y "fuga": el ultimo ya cerrado, que
  // el mes en curso esta a medias y daria una tasa inmejorable el dia 2
  const refMonthId = useMemo(() => lastClosedMonthId(sides[0]), [sides])
  const rate = useMemo(() => {
    if (!refMonthId) return null
    if (!isTogether) return savingsRate(source, refMonthId)
    const income = sum(
      sides.map((d) => monthActualIncomeJpy(d, refMonthId) ?? monthIncomeJpy(d, refMonthId)),
    )
    if (income <= 0) return null
    return (income - sum(sides.map((d) => monthTotals(d, refMonthId).totalJpy))) / income
  }, [isTogether, refMonthId, sides, source])
  const leak = useMemo(
    () => (refMonthId ? sum(sides.map((d) => leakJpy(d, refMonthId))) : 0),
    [refMonthId, sides],
  )
  // la lista de la fuga enseña solo lo que sale. Los recurrentes en negativo
  // (el abono de transporte, un descuento fijo) son dinero que entra: van
  // aparte, que en una lista titulada "lo que se va solo" no pintan nada
  const leakItems = useMemo(
    () =>
      refMonthId
        ? sides
            .flatMap((d) => recurringOfMonth(d, refMonthId).out)
            .sort((a, b) => b.amount - a.amount)
        : [],
    [refMonthId, sides],
  )
  const leakCredits = useMemo(
    () =>
      refMonthId
        ? sides
            .flatMap((d) => recurringOfMonth(d, refMonthId).credits)
            .sort((a, b) => a.amount - b.amount)
        : [],
    [refMonthId, sides],
  )
  const leakCreditJpy = useMemo(
    () => (refMonthId ? sum(sides.map((d) => recurringCreditJpy(d, refMonthId))) : 0),
    [refMonthId, sides],
  )
  const debts = useMemo(() => sides.flatMap((d) => debtAccounts(d)), [sides])
  const debtsTotalJpy = useMemo(() => sum(sides.map((d) => debtTotalJpy(d))), [sides])
  // el colchon se mide al ritmo real de gasto (ver `monthsOfRunway`), no con
  // la media sin filtrar de `stats`: esa cuenta meses vacios o solo de gasto
  // fijo (por ejemplo el mes en curso, recien creado) y hunde la media,
  // inflando los meses de colchon muy por encima de lo real. En "Juntos" no
  // hay una media filtrada de los dos, asi que solo ahi se cae al promedio de
  // `stats`. Sin ninguna base fiable no se da numero: un "0 meses" leeria
  // como "sin colchon" en vez de "no hay suficiente historial".
  const runway = useMemo(() => {
    if (!isTogether) return monthsOfRunway(source)
    return last && stats.averageJpy > 0 ? last.assetsJpy / stats.averageJpy : null
  }, [isTogether, source, last, stats.averageJpy])
  const projection = useMemo(
    () =>
      isTogether
        // en "Juntos", fcSides es [el mio, el de mi pareja] ya filtrados
        ? combinedProjectSavings(fcSides[0], fcSides[1] ?? null, HORIZONS)
        : projectSavings(fcSource, HORIZONS),
    [isTogether, fcSides, fcSource],
  )

  /* --- prevision: banda, ritmo medio y meta ------------------------- */

  // historico y banda salen de cada documento por separado y se suman, igual
  // que hacen combinedSnapshotSeries y combinedProjectSavings: sumar dos
  // previsiones hechas por separado es lo mismo que hace el resto de "Juntos"
  const history = useMemo(
    () => mergeNetWorthMonthly(sides.map((d) => netWorthMonthly(d, new Date(), payday))),
    [sides, payday],
  )
  // netWorthMonthly arrastra el ultimo dato conocido hasta el mes de hoy
  // porque la prevision tiene que arrancar en hoy. Para lo vivido eso pintaria
  // una recta plana donde en realidad no hay fotos, asi que la evolucion se
  // corta en el ultimo mes con foto de verdad
  const lastSnapshotMonth = useMemo(() => {
    let max = ''
    for (const d of sides) for (const s of d.snapshots) {
      const monthId = s.date.slice(0, 7)
      if (monthId > max) max = monthId
    }
    return max
  }, [sides])
  const lived = useMemo(
    () => (lastSnapshotMonth ? history.filter((h) => h.monthId <= lastSnapshotMonth) : history),
    [history, lastSnapshotMonth],
  )
  // lo que ha cambiado el patrimonio de un mes al siguiente, medido las dos
  // veces en el mismo punto del ciclo
  const monthDelta =
    lived.length >= 2 ? lived[lived.length - 1].netJpy - lived[lived.length - 2].netJpy : null

  // a que distancia del cierre quedo la foto con la que se midio un ciclo.
  // null cuando esta bien medido (o cuando no hay dia de cobro que comparar)
  const cycleEndOf = (monthId: string) =>
    `${monthId}-${String(referenceDayOfMonth(monthId, payday)).padStart(2, '0')}`
  const cycleGap = (monthId: string): number | null => {
    if (payday <= 0) return null
    const m = lived.find((h) => h.monthId === monthId)
    if (!m || !m.closed) return null
    const gap = m.date === null ? null : daysFromCycleEnd(m.date, payday)
    return gap !== null && gap <= CYCLE_GAP_OK ? null : (gap ?? -1)
  }

  // las fotos por mes, de la mas nueva a la mas vieja
  const snapshotMonths = useMemo(() => {
    const byMonth = new Map<string, Snapshot[]>()
    for (const s of [...data.snapshots].sort((a, b) => b.date.localeCompare(a.date))) {
      const monthId = s.date.slice(0, 7)
      const list = byMonth.get(monthId)
      if (list) list.push(s)
      else byMonth.set(monthId, [s])
    }
    return [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [data.snapshots])

  const bands = useMemo(
    () => mergeSavingsBands(fcSides.map((d) => projectSavingsBands(d, BAND_MONTHS))),
    [fcSides],
  )
  const pcts = useMemo(() => sumPercentiles(fcSides.map((d) => percentiles(d))), [fcSides])
  // el ahorro mensual al ritmo medio: la misma cuenta que el escenario
  // "realista" de projectSavings, pero mes a mes para poder dibujarlo
  const paceDeltaJpy = useMemo(() => {
    const deltas = fcSides.map((d) => {
      const average = recentActiveAverageJpy(d, 6)
      const income = forecastIncomeJpy(d)
      return average === null || income <= 0 ? null : income - average
    })
    return deltas.some((x) => x === null) ? null : sum(deltas as number[])
  }, [fcSides])
  // la meta es de una persona, no de dos: en "Juntos" no se dibuja, porque
  // mezclarla con el patrimonio de los dos diria algo que no es
  // lo que el patrimonio ha subido de verdad al mes, medido ciclo a ciclo. No
  // es lo mismo que `ingresos - gasto tipico`: eso es un modelo, y cuando los
  // dos no se parecen es el modelo el que suele estar mal
  const sourceMonthly = useMemo(
    () => netWorthMonthly(source, new Date(), payday),
    [source, payday],
  )
  // el ritmo medido (`sourceMonthly`) sale de las fotos, asi que no cambia con
  // el interruptor: lo unico que se mueve es la parte de modelo de la meta
  const goal = useMemo(
    () => (isTogether ? null : savingsGoal(fcSource, new Date(), 12, sourceMonthly)),
    [isTogether, fcSource, sourceMonthly],
  )
  // el veredicto sale del ritmo medido cuando lo hay; el del modelo se queda
  // de reserva para cuando todavia no hay dos ciclos que comparar
  const verdict = {
    real: goal?.realPaceJpy != null,
    eta: goal === null ? null : goal.realPaceJpy !== null ? goal.realEtaMonthId : goal.etaMonthId,
    onTrack: goal === null ? null : goal.realPaceJpy !== null ? goal.realOnTrack : goal.onTrack,
  }
  // cuando el modelo y la realidad no se parecen hay un dato mal puesto, y
  // callarselo deja la tarjeta diciendo dos cosas contrarias a la vez
  const paceMismatch =
    goal === null || goal.realPaceJpy === null || goal.medianMonthlyJpy === null
      ? null
      : goal.realPaceJpy > 0 && goal.medianMonthlyJpy <= 0
        ? ('forecast.goalPaceModelLow' as const)
        : goal.realPaceJpy <= 0 && goal.medianMonthlyJpy > 0
          ? ('forecast.goalPaceModelHigh' as const)
          : null
  // cuentas que aparecen de la nada de un ciclo a otro. El patrimonio pega un
  // escalon que no es ahorro ni gasto, y se cuela en cualquier resta que cruce
  // ese ciclo: es lo que hace que "llevas X ahorrado" y "ahorras Y al mes" no
  // se parezcan entre si
  const gaps = useMemo(
    () => (isTogether ? [] : cycleAccountGaps(source, sourceMonthly)),
    [isTogether, source, sourceMonthly],
  )

  // "1 meses" no lo dice nadie
  const nMonths = (n: number, last = false) =>
    n === 1
      ? t(last ? 'time.lastMonthOne' : 'time.monthOne')
      : t(last ? 'time.lastMonths' : 'time.months', { n: String(n) })

  // las dos fotos que entran en la cuenta, cuenta a cuenta
  const diff = useMemo(() => {
    if (!goal?.baseSnapshotId || !goal.nowSnapshotId || !goal.baseDate || !goal.nowDate) return null
    if (goal.baseSnapshotId === goal.nowSnapshotId) return null
    const signed = (n: number) => `${n > 0 ? '+' : ''}${fmtJpy(n, lang)}`
    const rows = accountChangesBetween(source, goal.baseSnapshotId, goal.nowSnapshotId).map((c) => [
      c.name,
      c.fromJpy === null ? '—' : fmtJpy(c.fromJpy, lang),
      c.toJpy === null ? '—' : fmtJpy(c.toJpy, lang),
      c.deltaJpy === 0 ? '—' : signed(c.deltaJpy),
    ])
    rows.push([
      t('savings.net'),
      fmtJpy(goal.baseJpy, lang),
      fmtJpy(goal.baseJpy + goal.savedJpy, lang),
      signed(goal.savedJpy),
    ])
    return { rows, total: signed(goal.savedJpy), fromDate: goal.baseDate, toDate: goal.nowDate }
  }, [goal, source, lang, t])

  // lo que se suele ingresar: con un sueldo que varia, el del mes en curso no
  // vale para proyectar dos años
  const typicalIncome = useMemo(
    () => (isTogether ? null : typicalIncomeJpy(source)),
    [isTogether, source],
  )

  // como va el ciclo que aun no ha cerrado
  const cycle = useMemo(
    () => (isTogether ? null : currentCycle(source, sourceMonthly, new Date(), payday)),
    [isTogether, source, sourceMonthly, payday],
  )
  const backtest = useMemo(() => backtestForecast(fcSource), [fcSource])
  // los apuntes futuros de los dos: `upcomingExpenses` solo mira `expenses`,
  // asi que juntarlos aqui basta para la vista combinada
  const upcoming = useMemo(
    () => upcomingExpenses({ ...data, expenses: sides.flatMap((d) => d.expenses) }),
    [data, sides],
  )
  const limitJpy = useMemo(() => sum(sides.map((d) => d.settings.defaultLimitJpy)), [sides])

  /** Una celda de la tabla de escenarios, con su version corta y su version entera. */
  const cell = (v: number | null | undefined) =>
    v == null
      ? { short: t('common.none'), full: t('common.none') }
      : { short: fmtCompact(v, lang), full: fmtJpy(v, lang) }
  // el eje del patrimonio llega a los millones: "6000k" no se lee, "6 M" si
  const fmtBigTick = (n: number) =>
    n === 0
      ? '0'
      : n >= 1_000_000
        ? `${fmtNumber(n / 1_000_000, lang, 1)} M`
        : `${fmtNumber(n / 1000, lang)}k`

  /** Historico (ultimos 12 meses) y prevision en una sola serie de puntos. */
  const chart = useMemo(() => {
    const past = history.slice(-12)
    if (!past.length || !bands.length) return null
    const startJpy = past[past.length - 1].netJpy
    const paceAt = (k: number) => (paceDeltaJpy === null ? null : startJpy + paceDeltaJpy * k)

    const points: LinePoint[] = past.map((h, i) => ({
      x: i,
      label: fmtMonthAxis(h.monthId, lang),
      values: { actual: h.netJpy, median: null, pace: null, low: null, high: null },
    }))
    // el ultimo punto real es tambien el primero de la prevision: sin esto
    // las lineas de futuro arrancan flotando, separadas de lo vivido
    const join = points[points.length - 1]
    join.values = {
      ...join.values,
      median: startJpy,
      low: startJpy,
      high: startJpy,
      pace: paceAt(0),
    }
    bands.forEach((b, i) => {
      points.push({
        x: past.length + i,
        label: fmtMonthAxis(b.monthId, lang),
        values: {
          actual: null,
          median: b.medianJpy,
          low: b.lowJpy,
          high: b.highJpy,
          pace: paceAt(b.months),
        },
      })
    })
    return { points, dividerAt: past.length - 1 }
  }, [history, bands, paceDeltaJpy, lang])
  // mismas bases que usa projectSavings, solo para mostrar el desglose. En
  // "Juntos" no hay un unico ingreso/limite/tope de cada uno: se enseñan los
  // dos por separado (el tuyo + el de tu pareja), ya que el total del
  // pronostico tambien es la suma de los dos por separado
  const projectedIncomeJpy = source.settings.defaultIncomeJpy
  const projectedCategorySpendJpy =
    categoryLimitsJpy(source.categories) +
    source.settings.defaultRentJpy +
    sum(source.settings.defaultExtras.map((x) => x.amount))
  const partnerIncomeJpy = household.partnerData?.settings.defaultIncomeJpy ?? 0
  const partnerLimitJpy = household.partnerData?.settings.defaultLimitJpy ?? 0
  const partnerCategorySpendJpy = household.partnerData
    ? categoryLimitsJpy(household.partnerData.categories) +
      household.partnerData.settings.defaultRentJpy +
      sum(household.partnerData.settings.defaultExtras.map((x) => x.amount))
    : 0
  // "tuyo + de tu pareja" en vez de un solo numero, para que el desglose de
  // "Juntos" siga siendo trazable en vez de ocultarse sin mas
  const incomeText = isTogether
    ? `${fmtJpy(projectedIncomeJpy, lang)} + ${fmtJpy(partnerIncomeJpy, lang)}`
    : fmtJpy(projectedIncomeJpy, lang)
  const limitText = isTogether
    ? `${fmtJpy(source.settings.defaultLimitJpy, lang)} + ${fmtJpy(partnerLimitJpy, lang)}`
    : fmtJpy(source.settings.defaultLimitJpy, lang)
  const spendText = isTogether
    ? `${fmtJpy(projectedCategorySpendJpy, lang)} + ${fmtJpy(partnerCategorySpendJpy, lang)}`
    : fmtJpy(projectedCategorySpendJpy, lang)

  // si toca la foto del cierre del ciclo (solo en "lo mio": la foto es de uno)
  const due = useMemo(() => snapshotDue(data, new Date(), payday), [data, payday])

  // "esta cuenta solo cambio de sitio": la app no puede saberlo mirando las
  // fotos -un traspaso y una cuenta que llevaba sin apuntarse salen igual- asi
  // que se pregunta una vez y se recuerda
  const markMoved = (key: string) => {
    const cur = data.settings.movedAccounts ?? []
    if (cur.includes(key)) return
    dispatch({ type: 'patchSettings', patch: { movedAccounts: [...cur, key] } })
  }

  const addSnapshot = () => {
    const template = series.length ? data.snapshots.find((s) => s.id === last?.id) : undefined
    dispatch({
      type: 'upsertSnapshot',
      snapshot: {
        id: uid('s'),
        date: todayIso(),
        accounts: template
          ? template.accounts.map((a) => ({ ...a, id: uid('a') }))
          : [{ id: uid('a'), name: '', amount: 0, currency: 'JPY' }],
      },
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-semibold text-ink">{t('savings.title')}</h1>
        <div className="flex items-center gap-2">
          {household.partnerLink && (
            <Segmented<HouseholdViewScope>
              label={t('household.scope')}
              value={scope}
              onChange={setScope}
              options={[
                { id: 'mine', label: t('household.scope.mine') },
                { id: 'partner', label: t('household.scope.partner') },
                { id: 'together', label: t('household.scope.together') },
              ]}
            />
          )}
          {scope === 'mine' && (
            <Button variant="primary" size="sm" onClick={addSnapshot}>
              <Icon name="plus" />
              {t('savings.add')}
            </Button>
          )}
        </div>
      </div>

      {/* el aviso de la foto del cierre. Es lo unico que hace falta hacer bien
          para que todo lo demas cuadre: una foto la vispera de cobrar */}
      {scope === 'mine' && due && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-ink">
                {due.daysLeft === 0
                  ? t('savings.dueToday')
                  : t('savings.dueSoon', { days: String(due.daysLeft) })}
              </p>
              <p className="mt-0.5 text-[11px] text-muted">
                {t('savings.dueWhy', { date: fmtDate(due.endDate, lang) })}
              </p>
            </div>
            <Button variant="primary" size="sm" onClick={addSnapshot}>
              <Icon name="plus" />
              {t('savings.add')}
            </Button>
          </div>
        </Card>
      )}

      {partnerMissing ? (
        <Card>
          <p className="text-sm text-muted">{t('household.noPartnerDataYet')}</p>
        </Card>
      ) : series.length === 0 ? (
        <Card>
          <p className="text-sm text-muted">{t('savings.empty')}</p>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <StatTile
              label={t('savings.net')}
              value={fmtJpy(last?.netJpy ?? 0, lang)}
              secondary={fmtMoney((last?.netJpy ?? 0) * data.settings.defaultFxRate, cur, lang)}
              // mes contra mes y no foto contra foto: dos fotos seguidas
              // pueden caer una antes de cobrar y otra despues, y entonces
              // el "delta" es la nomina, no lo que has ahorrado
              delta={
                monthDelta === null
                  ? undefined
                  : `${(monthDelta >= 0 ? '+' : '') + fmtNumber(monthDelta, lang)} ¥ ${payday > 0 ? t('savings.vsPrevCycle') : t('stats.vsPrev')}`
              }
              deltaGood={monthDelta === null ? undefined : monthDelta >= 0}
            />
            <StatTile label={t('savings.assets')} value={fmtJpy(last?.assetsJpy ?? 0, lang)} />
            <StatTile label={t('savings.debts')} value={fmtJpy(last?.debtsJpy ?? 0, lang)} />
            <StatTile
              label={t('savings.rate')}
              value={rate === null ? t('common.none') : fmtPercent(rate, lang)}
              secondary={refMonthId ? fmtMonth(refMonthId, lang) : undefined}
              hint={rate === null ? t('savings.rateUnknownHint') : t('savings.rateHint')}
            />
            <StatTile
              label={t('savings.leak')}
              value={fmtJpy(leak, lang)}
              secondary={refMonthId ? fmtMonth(refMonthId, lang) : t('savings.refMonthNone')}
              hint={t('savings.leakHint')}
            />
            <StatTile
              label={t('savings.months')}
              value={runway === null ? t('common.none') : fmtNumber(runway, lang, 1)}
              hint={runway === null ? t('savings.monthsUnknownHint') : t('savings.monthsHint')}
            />
          </div>

          <Card
            title={t('savings.evolution')}
            actions={
              <Button size="sm" onClick={() => setTables((v) => !v)}>
                {tables ? t('action.chart') : t('action.table')}
              </Button>
            }
          >
            {/* un punto por mes, no una foto por punto: dentro de un mes el
                patrimonio baja hasta la nomina y pega el salto, asi que
                encadenar fotos sueltas dibuja un diente de sierra que no
                dice nada. Las fotos siguen enteras en la tabla y abajo */}
            <Lines
              data={lived.map((h, i) => ({
                x: i,
                label: fmtMonth(h.monthId, lang, true),
                values: { net: h.netJpy, assets: h.assetsJpy },
              }))}
              series={[
                { key: 'net', label: t('savings.net'), color: seriesVar(0) },
                { key: 'assets', label: t('savings.assets'), color: seriesVar(2) },
              ]}
              fmtValue={(n) => fmtJpy(n, lang)}
              fmtTick={(n) => fmtNumber(n / 1000, lang) + 'k'}
              fmtX={(x) => fmtMonthAxis(lived[x]?.monthId ?? '', lang)}
              title={t('savings.evolution')}
              area
            />
            <p className="mt-2 text-[11px] text-muted">
              {payday > 0
                ? t('savings.evolutionPayday', { day: payday })
                : t('savings.evolutionNoPayday')}
            </p>
            {tables && (
              <DataTable
                caption={t('savings.evolution')}
                columns={[t('fields.date'), t('savings.assets'), t('savings.debts'), t('savings.net')]}
                rows={series.map((s) => [
                  fmtDate(s.date, lang),
                  fmtNumber(s.assetsJpy, lang),
                  fmtNumber(s.debtsJpy, lang),
                  fmtNumber(s.netJpy, lang),
                ])}
              />
            )}
          </Card>

          <Card title={t('savings.forecast')} hint={t('savings.forecastHint')}>
            {/* el interruptor va dentro de la tarjeta a proposito: solo afecta
                a lo que se preve aqui, no a lo medido de mas arriba */}
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Toggle
                checked={excludeExtra}
                onChange={setExcludeExtra}
                label={t('stats.excludeExtraordinary')}
              />
              <span className="text-[11px] text-muted">
                {extraCount === 0
                  ? t('forecast.excludeNone')
                  : t(excludeExtra ? 'forecast.excludeOn' : 'forecast.excludeOff', {
                      x:
                        extraCount === 1
                          ? t('forecast.extraOne')
                          : t('forecast.extras', { n: String(extraCount) }),
                    })}
              </span>
            </div>
            {excludeExtra && (
              <p className="mb-3 text-[11px] text-muted">{t('forecast.excludeHint')}</p>
            )}
            {chart ? (
              <>
                <BandLines
                  data={chart.points}
                  series={[
                    { key: 'actual', label: t('forecast.actual'), color: seriesVar(0) },
                    { key: 'median', label: t('forecast.median'), color: seriesVar(0), dashed: true },
                    ...(paceDeltaJpy === null
                      ? []
                      : [
                          {
                            key: 'pace',
                            label: t('forecast.pace'),
                            color: seriesVar(3),
                            dashed: true,
                          },
                        ]),
                  ]}
                  band={{
                    lowKey: 'low',
                    highKey: 'high',
                    color: seriesVar(2),
                    label: t('forecast.band'),
                  }}
                  goal={goal ? { value: goal.targetJpy, label: t('forecast.goal') } : undefined}
                  dividerAt={chart.dividerAt}
                  dividerLabel={t('forecast.today')}
                  fmtValue={(n) => fmtJpy(n, lang)}
                  fmtTick={fmtBigTick}
                  title={t('forecast.chart')}
                />
                {pcts && (
                  <p className="mt-2 text-[11px] text-muted">
                    {t('forecast.percentiles', {
                      n: pcts.monthCount,
                      p25: fmtJpy(pcts.p25, lang),
                      p50: fmtJpy(pcts.p50, lang),
                      p75: fmtJpy(pcts.p75, lang),
                    })}
                  </p>
                )}
                <p className="mt-1 text-[11px] text-muted">
                  {t('forecast.bandNote', { n: bands.length })}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted">{t('forecast.noData')}</p>
            )}

            {/* la meta: que falta y si se llega a tiempo */}
            {isTogether ? (
              <p className="mt-2 text-[11px] text-muted">{t('forecast.goalTogether')}</p>
            ) : goal === null ? (
              <p className="mt-2 text-[11px] text-muted">{t('forecast.goalNone')}</p>
            ) : goal.missingJpy === 0 ? (
              <p className="mt-2 text-xs" style={{ color: 'var(--good-text)' }}>
                {t('forecast.goalDone', { target: fmtJpy(goal.targetJpy, lang) })}
              </p>
            ) : (
              <p className="mt-2 text-xs text-ink-2">
                {/* en "ahorrar" contado desde el dia en que se fijo, lo
                    ahorrado se acumula y se puede enseñar el progreso */}
                {goal.mode === 'save' && goal.anchor === 'fixed' && (
                  <>
                    {t(
                      goal.baseDate && goal.nowDate
                        ? 'forecast.goalProgressDates'
                        : 'forecast.goalProgress',
                      {
                        saved: fmtJpy(goal.savedJpy, lang),
                        goal: fmtJpy(goal.targetJpy - goal.baseJpy, lang),
                        from: goal.baseDate ? fmtDate(goal.baseDate, lang) : '',
                        to: goal.nowDate ? fmtDate(goal.nowDate, lang) : '',
                        // la resta entera a la vista: con los dos extremos
                        // puestos se ve de un golpe cual de los dos es el
                        // que esta mal, que es lo que no se podia hacer
                        fromJpy: fmtJpy(goal.baseJpy, lang),
                        toJpy: fmtJpy(goal.baseJpy + goal.savedJpy, lang),
                      },
                    )}{' '}
                  </>
                )}
                {goal.mode === 'save' && goal.anchor === 'rolling'
                  ? // contado desde hoy no hay progreso que contar: lo que
                    // falta es siempre la meta entera
                    t('forecast.goalRolling', {
                      goal: fmtJpy(goal.targetJpy - goal.baseJpy, lang),
                      monthly: fmtJpy(goal.requiredMonthlyJpy, lang),
                      due: fmtMonth(goal.dueMonthId, lang),
                    })
                  : t('forecast.goalMissing', {
                      missing: fmtJpy(goal.missingJpy, lang),
                      monthly: fmtJpy(goal.requiredMonthlyJpy, lang),
                      due: fmtMonth(goal.dueMonthId, lang),
                    })}{' '}
                {goal.monthsLeft === 0 && (
                  <>{t('forecast.goalOverdue', { due: fmtMonth(goal.dueMonthId, lang) })} </>
                )}
                {/* el veredicto va con lo medido, no con el modelo: lo que
                    el patrimonio ha hecho de verdad manda sobre una cuenta
                    que depende del ingreso que haya puesto en Ajustes */}
                <span
                  style={{
                    color:
                      verdict.onTrack === null
                        ? 'var(--text-muted)'
                        : verdict.onTrack
                          ? 'var(--good-text)'
                          : 'var(--serious)',
                  }}
                >
                  {verdict.onTrack === null
                    ? t('forecast.goalUnknown')
                    : verdict.eta === null
                      ? t(verdict.real ? 'forecast.goalRealNever' : 'forecast.goalNever', {
                          monthly: fmtJpy(goal.requiredMonthlyJpy, lang),
                          pace: fmtJpy(goal.realPaceJpy ?? 0, lang),
                        })
                      : t(
                          verdict.real
                            ? verdict.onTrack
                              ? 'forecast.goalRealOnTrack'
                              : 'forecast.goalRealLate'
                            : verdict.onTrack
                              ? 'forecast.goalOnTrack'
                              : 'forecast.goalLate',
                          {
                            eta: fmtMonth(verdict.eta, lang),
                            pace: fmtJpy(goal.realPaceJpy ?? 0, lang),
                            months: nMonths(goal.realPaceMonths ?? 0, true),
                          },
                        )}
                </span>
              </p>
            )}
            {goal?.datesNotComparable && (
              <p className="mt-2 text-[11px]" style={{ color: 'var(--serious)' }}>
                {t('forecast.goalDatesOff', {
                  from: goal.baseDate ? fmtDate(goal.baseDate, lang) : '',
                  to: goal.nowDate ? fmtDate(goal.nowDate, lang) : '',
                })}
              </p>
            )}
            {/* la resta cuenta por cuenta. Un total no se puede revisar: una
                lista de "esta bajo 40.000, esta subio 229 €" si */}
            {diff && (
              <Collapsible
                id="savings.goalDiff"
                title={t('forecast.diffTitle')}
                summary={diff.total}
                defaultOpen={false}
                className="mt-3"
              >
                <p className="mb-1 text-[11px] text-muted">
                  {t('forecast.diffHint', {
                    from: fmtDate(diff.fromDate, lang),
                    to: fmtDate(diff.toDate, lang),
                  })}
                </p>
                <DataTable
                  caption={t('forecast.diffTitle')}
                  columns={[
                    t('savings.account'),
                    fmtDate(diff.fromDate, lang),
                    fmtDate(diff.toDate, lang),
                    t('forecast.diffDelta'),
                  ]}
                  rows={diff.rows}
                />
              </Collapsible>
            )}

            {/* el ritmo desde que se puso la meta, aparte de la media larga:
                medio año arrastra meses de antes de proponerse nada */}
            {goal?.sinceGoalPace && (
              <p className="mt-2 text-[11px] text-muted">
                {t(
                  goal.sinceGoalEtaMonthId === null
                    ? 'forecast.sinceGoalNever'
                    : 'forecast.sinceGoal',
                  {
                    month: fmtMonth(data.settings.savingsGoalStartMonthId ?? '', lang),
                    pace: fmtJpy(goal.sinceGoalPace.jpy, lang),
                    months: nMonths(goal.sinceGoalPace.months),
                    eta: goal.sinceGoalEtaMonthId
                      ? fmtMonth(goal.sinceGoalEtaMonthId, lang)
                      : '',
                  },
                )}
              </p>
            )}
            {typicalIncome && typicalIncome.minJpy !== typicalIncome.maxJpy && (
              <p className="mt-2 text-[11px] text-muted">
                {t('forecast.incomeVaries', {
                  income: fmtJpy(typicalIncome.jpy, lang),
                  months: String(typicalIncome.monthCount),
                  min: fmtJpy(typicalIncome.minJpy, lang),
                  max: fmtJpy(typicalIncome.maxJpy, lang),
                })}
              </p>
            )}
            {/* el ciclo en curso, aparte: es el numero que uno tiene en la
                cabeza al mirar la cuenta, y sin el la media de medio año
                parece mentira */}
            {cycle && (
              <p className="mt-2 text-[11px] text-muted">
                {t(cycle.daysLeft === 0 ? 'forecast.thisCycleLast' : 'forecast.thisCycle', {
                  amount: `${cycle.jpy >= 0 ? '+' : ''}${fmtJpy(cycle.jpy, lang)}`,
                  days: String(cycle.daysLeft),
                  date: fmtDate(cycle.endDate, lang),
                })}
              </p>
            )}
            {gaps.map((g) => (
              <p key={`${g.monthId}-${g.key}`} className="mt-2 text-[11px]" style={{ color: 'var(--serious)' }}>
                {t('forecast.accountGap', {
                  name: g.name,
                  amount: fmtJpy(g.jpy, lang),
                  month: fmtMonth(g.monthId, lang),
                })}{' '}
                <Button size="sm" variant="outline" onClick={() => markMoved(g.key)}>
                  {t('forecast.accountGapMoved')}
                </Button>
              </p>
            ))}
            {paceMismatch && (
              <p className="mt-2 text-[11px]" style={{ color: 'var(--serious)' }}>
                {t(paceMismatch)}
              </p>
            )}

            {/* escenarios: cuatro filas por tres plazos */}
            <h3 className="mt-4 mb-1 text-[11px] font-semibold tracking-wide text-ink-2 uppercase">
              {t('forecast.scenarios')}
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs tabular-nums">
                <caption className="sr-only">{t('forecast.scenarios')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="py-1 pr-2 text-left text-[11px] font-medium text-muted">
                      {t('forecast.scenario')}
                    </th>
                    {HORIZONS.map((h) => (
                      <th
                        key={h}
                        scope="col"
                        className="py-1 pl-2 text-right text-[11px] font-medium whitespace-nowrap text-muted"
                      >
                        {t(`forecast.horizon${h}` as 'forecast.horizon6')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <ScenarioRow
                    label={t('forecast.rowReal')}
                    hint={
                      isTogether || recentAverageJpy === null
                        ? t('totals.savingsRealisticNoData')
                        : t('totals.savingsRealisticHint', {
                            income: incomeText,
                            avg: fmtJpy(recentAverageJpy, lang),
                          })
                    }
                    values={HORIZONS.map((h) =>
                      cell(projection.find((p) => p.months === h)?.realisticJpy),
                    )}
                  />
                  <ScenarioRow
                    label={t('forecast.rowBand')}
                    hint={t('forecast.chartHint')}
                    values={HORIZONS.map((h) => {
                      const b = bands.find((p) => p.months === h)
                      if (!b) return { short: t('common.none'), full: t('common.none') }
                      return {
                        short: `${fmtCompact(b.lowJpy, lang)} – ${fmtCompact(b.highJpy, lang)}`,
                        full: `${fmtJpy(b.lowJpy, lang)} – ${fmtJpy(b.highJpy, lang)}`,
                      }
                    })}
                  />
                  <ScenarioRow
                    muted
                    label={t('forecast.rowLimit')}
                    hint={t('totals.savingsWorstLimitHint', { income: incomeText, limit: limitText })}
                    values={HORIZONS.map((h) =>
                      cell(projection.find((p) => p.months === h)?.worstCaseJpy),
                    )}
                  />
                  <ScenarioRow
                    muted
                    label={t('forecast.rowCategoryLimits')}
                    hint={t('totals.savingsWorstCategoryLimitsHint', {
                      income: incomeText,
                      spend: spendText,
                    })}
                    values={HORIZONS.map((h) =>
                      cell(projection.find((p) => p.months === h)?.worstCaseByCategoryJpy),
                    )}
                  />
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-muted">{t('forecast.ceilingNote')}</p>
            {pcts && limitJpy > 0 && limitJpy < pcts.p50 && (
              <p className="mt-1 text-[11px]" style={{ color: 'var(--serious)' }}>
                {t('forecast.limitBelowMedian', {
                  limit: fmtJpy(limitJpy, lang),
                  median: fmtJpy(pcts.p50, lang),
                })}
              </p>
            )}
          </Card>

          <Collapsible
            id="savings.upcoming"
            title={t('upcoming.title')}
            hint={t('upcoming.hint')}
            summary={fmtJpy(upcoming.totalJpy, lang)}
          >
            {upcoming.groups.length === 0 ? (
              <p className="text-sm text-muted">{t('upcoming.empty')}</p>
            ) : (
              <ul className="space-y-3">
                {upcoming.groups.map((g) => (
                  <li key={g.monthId}>
                    <div className="flex items-baseline justify-between gap-3 text-xs font-semibold text-ink">
                      <span>{fmtMonth(g.monthId, lang, true)}</span>
                      <span className="tabular-nums">{fmtJpy(g.totalJpy, lang)}</span>
                    </div>
                    <ul className="mt-1">
                      {g.items.map((e) => (
                        <li
                          key={e.id}
                          className="flex items-baseline justify-between gap-3 border-t border-hairline py-1.5 first:border-0"
                        >
                          <span className="min-w-0 truncate text-sm text-ink">
                            {e.day ? `${e.day} · ` : ''}
                            {e.label || t('fields.label')}
                          </span>
                          <span className="shrink-0 text-sm tabular-nums text-ink-2">
                            {fmtJpy(e.amount, lang)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
                <li className="flex items-baseline justify-between gap-3 border-t border-hairline pt-2 text-sm font-semibold text-ink">
                  <span>{t('savings.debtTotal')}</span>
                  <span className="tabular-nums">{fmtJpy(upcoming.totalJpy, lang)}</span>
                </li>
              </ul>
            )}
            <p className="mt-3 text-[11px] text-muted">{t('upcoming.note')}</p>
          </Collapsible>

          <Collapsible
            id="savings.backtest"
            title={t('backtest.title')}
            hint={t('backtest.hint')}
            defaultOpen={false}
            summary={
              backtest
                ? fmtPercent(Math.abs(backtest.errorRatio), lang)
                : t('common.none')
            }
          >
            {backtest === null ? (
              <p className="text-sm text-muted">{t('backtest.none')}</p>
            ) : (
              <>
                <p className="text-sm text-ink">
                  {backtest.errorRatio < 0
                    ? t('backtest.short', {
                        error: fmtPercent(Math.abs(backtest.errorRatio), lang),
                      })
                    : t('backtest.over', { error: fmtPercent(backtest.errorRatio, lang) })}
                </p>
                <p className="mt-1 text-xs text-ink-2">
                  {t('backtest.detail', {
                    n: backtest.trainMonthCount,
                    cut: fmtMonth(backtest.cutMonthId, lang),
                    predicted: fmtJpy(backtest.predictedJpy, lang),
                    months: backtest.testMonthIds.length,
                    actual: fmtJpy(backtest.actualJpy, lang),
                  })}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {t('backtest.inside', {
                    n: backtest.insideBand,
                    m: backtest.testMonthIds.length,
                  })}
                </p>
              </>
            )}
          </Collapsible>

          <Collapsible
            id="savings.debts"
            title={t('savings.debtList')}
            hint={t('savings.debtListHint')}
            summary={fmtJpy(debtsTotalJpy, lang)}
          >
            {debts.length === 0 ? (
              <p className="text-sm text-muted">{t('savings.debtEmpty')}</p>
            ) : (
              <ul>
                {debts.map((a) => (
                  <li
                    key={a.id}
                    className="flex items-baseline justify-between gap-3 border-t border-hairline py-1.5 first:border-0"
                  >
                    <span className="min-w-0 truncate text-sm text-ink">
                      {a.name || t('savings.account')}
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-[var(--critical)]">
                      {a.currency === 'JPY'
                        ? fmtJpy(a.amount, lang)
                        : fmtMoney(a.amount, a.currency, lang)}
                    </span>
                  </li>
                ))}
                <li className="flex items-baseline justify-between gap-3 border-t border-hairline pt-2 text-sm font-semibold text-ink">
                  <span>{t('savings.debtTotal')}</span>
                  <span className="tabular-nums">{fmtJpy(debtsTotalJpy, lang)}</span>
                </li>
              </ul>
            )}
            <p className="mt-3 text-[11px] text-muted">{t('savings.debtNote')}</p>
          </Collapsible>

          <Collapsible
            id="savings.leak"
            title={t('savings.leakCard')}
            hint={
              refMonthId
                ? t('savings.leakCardHint', { month: fmtMonth(refMonthId, lang) })
                : t('savings.refMonthNone')
            }
            summary={fmtJpy(leak, lang)}
            defaultOpen={false}
          >
            {leakItems.length === 0 ? (
              <p className="text-sm text-muted">{t('savings.leakEmpty')}</p>
            ) : (
              <ul>
                {leakItems.map((e) => (
                  <li
                    key={e.id}
                    className="flex items-baseline justify-between gap-3 border-t border-hairline py-1.5 first:border-0"
                  >
                    <span className="min-w-0 truncate text-sm text-ink">
                      {e.label || t('fields.label')}
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-ink-2">
                      {fmtJpy(e.amount, lang)}
                    </span>
                  </li>
                ))}
                <li className="flex items-baseline justify-between gap-3 border-t border-hairline pt-2 text-sm font-semibold text-ink">
                  <span>{t('savings.debtTotal')}</span>
                  <span className="tabular-nums">{fmtJpy(leak, lang)}</span>
                </li>
              </ul>
            )}
            {leakCredits.length > 0 && (
              <p className="mt-3 text-[11px]" style={{ color: 'var(--good-text)' }}>
                {t('savings.leakCredits', {
                  amount: fmtJpy(leakCreditJpy, lang),
                  names: leakCredits
                    .map((e) => e.label || t('fields.label'))
                    .slice(0, 3)
                    .join(', '),
                })}
              </p>
            )}
            <p className="mt-3 text-[11px] text-muted">{t('savings.leakNote')}</p>
          </Collapsible>
        </>
      )}

      {/* fotos individuales: siempre las mias, nunca las de la pareja (de
          solo lectura, no tiene sentido editarlas ni mezclarlas aqui) */}
      {/* agrupadas por mes y plegables: con los meses van siendo muchas, y
          sueltas en una lista infinita no hay quien encuentre nada. No se
          borra ninguna: son datos escritos a mano */}
      {scope === 'mine' && (
        <div className="space-y-3">
          {snapshotMonths.map(([monthId, items], i) => (
            <Collapsible
              key={monthId}
              id={`savings.snapshots.${monthId}`}
              title={fmtMonth(monthId, lang, true)}
              summary={fmtJpy(
                lived.find((h) => h.monthId === monthId)?.netJpy ??
                  snapshotTotals(items[0], data.settings.defaultFxRate).netJpy,
                lang,
              )}
              defaultOpen={i === 0}
            >
              {/* un ciclo sin foto de cierre no es un mes sin ahorrar: es un
                  mes del que no se sabe. Decirlo es mejor que arrastrar el
                  valor del anterior como si nada */}
              {gaps
                .filter((g) => g.monthId === monthId)
                .map((g) => (
                  <p
                    key={g.name}
                    className="mb-2 text-[11px]"
                    style={{ color: 'var(--serious)' }}
                  >
                    {t('savings.accountAppeared', {
                      name: g.name,
                      amount: fmtJpy(g.jpy, lang),
                    })}
                  </p>
                ))}
              {cycleGap(monthId) !== null && (
                <p className="mb-2 text-[11px]" style={{ color: 'var(--serious)' }}>
                  {t(
                    // -1 es "ni una foto en todo el ciclo"; lo demas es una
                    // foto que la hay, pero demasiado lejos del cierre
                    cycleGap(monthId) === -1 ? 'savings.cycleUnmeasured' : 'savings.cycleFar',
                    {
                      date: fmtDate(cycleEndOf(monthId), lang),
                      days: String(cycleGap(monthId)),
                    },
                  )}
                </p>
              )}
              <div className="grid gap-3 lg:grid-cols-2">
                {items.map((s) => (
                  <SnapshotCard key={s.id} snapshot={s} />
                ))}
              </div>
            </Collapsible>
          ))}
        </div>
      )}
    </div>
  )
}
