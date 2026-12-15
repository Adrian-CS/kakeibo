import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react'
import type {
  Account,
  AppData,
  Category,
  Expense,
  FixedItem,
  MonthData,
  Settings,
  Snapshot,
  SyncState,
} from '../lib/types'
import { loadData, saveData } from '../lib/storage'
import { idbBackupStore, runDailyBackup } from '../lib/backup'
import { emptyData, monthIdOf, newMonth } from '../lib/defaults'
import { getMonth, overspendDebt, renameLabelIn, shiftMonth } from '../lib/calc'
import { translator, type TFunc } from '../lib/i18n'
import { uid } from '../lib/id'
import { nowIso, stampAsNew } from '../lib/sync'
import { MAX_SLOTS } from '../lib/palette'

type Action =
  | { type: 'replace'; data: AppData }
  /** como `replace`, pero conservando la fecha del documento fusionado */
  | { type: 'applyMerge'; data: AppData }
  | { type: 'ensureMonth'; monthId: string }
  | { type: 'patchMonth'; monthId: string; patch: Partial<MonthData> }
  | { type: 'addExpense'; expense: Omit<Expense, 'id'> }
  | { type: 'patchExpense'; id: string; patch: Partial<Expense> }
  /**
   * Mete de golpe los gastos de un CSV y guarda de paso lo aprendido al
   * revisarlos. Va en una sola accion para que deshacer deshaga la
   * importacion entera y no apunte a apunte.
   */
  | { type: 'importExpenses'; expenses: Omit<Expense, 'id'>[]; settings?: Partial<Settings> }
  /** cambia el nombre de un concepto en todos sus apuntes, casando por normalizeLabel */
  | { type: 'renameLabel'; from: string; to: string }
  | { type: 'deleteExpense'; id: string }
  | { type: 'addExtra'; monthId: string; extra: Omit<FixedItem, 'id'> }
  | { type: 'patchExtra'; monthId: string; id: string; patch: Partial<FixedItem> }
  | { type: 'deleteExtra'; monthId: string; id: string }
  | { type: 'copyFixed'; from: string; to: string }
  | { type: 'upsertCategory'; category: Category }
  | { type: 'deleteCategory'; id: string }
  | { type: 'moveCategory'; id: string; dir: -1 | 1 }
  | { type: 'upsertSnapshot'; snapshot: Snapshot }
  | { type: 'deleteSnapshot'; id: string }
  | { type: 'patchSettings'; patch: Partial<Settings> }
  | { type: 'patchSync'; patch: Partial<SyncState> }
  | { type: 'resetAll' }
  | { type: 'undo' }

interface State {
  data: AppData
  past: AppData[]
}

const MAX_HISTORY = 25
const MAX_TOMBSTONES = 2000
/** id fijo de la categoria "Otros" a la que van los gastos de una categoria borrada. */
const OTHER_CATEGORY_ID = 'other'

/**
 * Un cambio: entra en el historial de deshacer y sella la fecha del
 * documento, que es lo que usa la sincronizacion para saber que copia es
 * mas nueva.
 */
function withHistory(state: State, data: AppData): State {
  return {
    data: { ...data, updatedAt: nowIso() },
    past: [state.data, ...state.past].slice(0, MAX_HISTORY),
  }
}

/** Anota que algo se ha borrado, para que la fusion no lo resucite. */
function tomb(data: AppData, ...ids: string[]): AppData['deleted'] {
  const at = nowIso()
  return [...ids.map((id) => ({ id, at })), ...(data.deleted ?? [])].slice(0, MAX_TOMBSTONES)
}

/**
 * Si esta encendido (`autoDebtOnOverspend`) y el mes indicado se paso de su
 * limite, apunta la diferencia como deuda en Ahorros: en la ultima foto que
 * haya, o en una nueva, segun `autoDebtTarget`.
 *
 * No se repite: la cuenta generada lleva la marca `autoDebtMonthId` con ese
 * mes, y si ya existe una en cualquier foto no se vuelve a apuntar. Antes la
 * garantia era "solo al crear el mes siguiente", que fallaba justo cuando el
 * mes siguiente ya existia de antes (basta haber navegado hacia delante una
 * vez): entonces no se apuntaba nunca.
 */
function applyOverspendDebt(data: AppData, monthId: string): AppData {
  if (!data.settings.autoDebtOnOverspend) return data
  const already = data.snapshots.some((s) => s.accounts.some((a) => a.autoDebtMonthId === monthId))
  if (already) return data
  const debt = overspendDebt(data, monthId)
  if (!debt) return data

  const t = translator(data.settings.lang)
  // fecha corta tipo "26-08-31": el idioma solo afecta a la palabra, no a la
  // fecha, para que quede igual de legible en cualquier idioma
  const account: Account = {
    id: uid('a'),
    name: `${t('savings.autoDebtLabel')} ${debt.date.slice(2)}`,
    amount: debt.amountJpy,
    currency: 'JPY',
    isDebt: true,
    autoDebtMonthId: monthId,
  }
  const at = nowIso()
  const last = [...data.snapshots].sort((a, b) => a.date.localeCompare(b.date)).at(-1)

  if (data.settings.autoDebtTarget === 'newSnapshot' || !last) {
    const snapshot: Snapshot = {
      id: uid('s'),
      date: debt.date,
      accounts: [...(last?.accounts.map((a) => ({ ...a, id: uid('a') })) ?? []), account],
      updatedAt: at,
    }
    return { ...data, snapshots: [...data.snapshots, snapshot] }
  }

  return {
    ...data,
    snapshots: data.snapshots.map((s) =>
      s.id === last.id ? { ...s, accounts: [...s.accounts, account], updatedAt: at } : s,
    ),
  }
}

/**
 * Apunta como deuda el sobregasto del mes que acaba de cerrar (el anterior a
 * hoy), si toca. Se mira en cada arranque y cada vez que se navega de mes,
 * NO al crear el mes siguiente: los meses se pueden haber creado mucho antes
 * -basta navegar hacia delante una vez, y quedan creados hasta donde
 * llegaras-, y entonces ese "al crear el siguiente" no volvia a pasar nunca
 * y el sobregasto no se apuntaba jamas. Se mira solo el ultimo mes cerrado,
 * nunca meses mas viejos ni el que esta en curso (que aun no ha cerrado).
 */
function auditClosedMonth(data: AppData): AppData {
  return applyOverspendDebt(data, shiftMonth(monthIdOf(), -1))
}

/**
 * Crea el mes si no existe. Con `autoFillFixed` copia del mes anterior el
 * alquiler, el ingreso previsto, los extras y los gastos recurrentes, para no
 * teclearlos cada mes. Solo rellena desde un mes anterior que exista, y nunca
 * meses muy futuros. De paso audita el mes que acaba de cerrar (ver
 * `auditClosedMonth`), tanto si hay mes nuevo que crear como si no.
 */
function ensureMonth(data: AppData, monthId: string): AppData {
  const audited = auditClosedMonth(data)
  if (audited.months.some((m) => m.id === monthId)) return audited

  const fresh = newMonth(monthId, audited.settings)
  const prevId = shiftMonth(monthId, -1)
  const prev = audited.months.find((m) => m.id === prevId)
  const tooFar = monthId > shiftMonth(monthIdOf(), 1)

  if (!audited.settings.autoFillFixed || !prev || tooFar) {
    return { ...audited, months: [...audited.months, fresh] }
  }

  const at = nowIso()
  const recurring = audited.expenses
    .filter((e) => e.monthId === prevId && e.kind === 'recurring')
    .map((e) => ({ ...e, id: uid('e'), monthId, day: null, updatedAt: at }))

  return {
    ...audited,
    expenses: [...audited.expenses, ...recurring],
    months: [
      ...audited.months,
      {
        ...fresh,
        rentJpy: prev.rentJpy,
        fxRate: prev.fxRate,
        limitJpy: prev.limitJpy,
        incomeJpy: prev.incomeJpy,
        extras: prev.extras.map((x) => ({ ...x, id: uid('x') })),
        updatedAt: at,
      },
    ],
  }
}

function reducer(state: State, action: Action): State {
  const { data } = state
  switch (action.type) {
    // se marca como recien editado entero: si no, los apuntes conservan la
    // fecha que tenian al exportarlos y la sincronizacion los compara con la
    // nube por esa fecha vieja, perdiendo el pulso y deshaciendo el reemplazo
    // justo despues de importar
    case 'replace':
      return withHistory(state, stampAsNew(action.data))

    // "Borrar todo": vacia el dispositivo Y dejar marcas de borrado de todo
    // lo que habia, para que la sincronizacion se entere de que es un borrado
    // a proposito y no un dispositivo nuevo. Sin esto, en cuanto sincroniza
    // el propio `isBlankDevice` interpretaba "no tengo nada" como "aun no me
    // he sincronizado nunca" y volvia a bajar la copia vieja de la nube,
    // deshaciendo el borrado.
    case 'resetAll': {
      const fresh = emptyData()
      // las categorias por defecto y el mes en curso los vuelve a crear
      // `emptyData()` con el mismo id de siempre: si se marcan como borrados
      // igualmente, nacen ya con su propia marca de borrado encima
      const freshIds = new Set([
        ...fresh.categories.map((c) => c.id),
        ...fresh.months.map((m) => m.id),
      ])
      const oldIds = [
        ...data.categories.map((c) => c.id),
        ...data.expenses.map((e) => e.id),
        ...data.months.map((m) => m.id),
        ...data.snapshots.map((s) => s.id),
      ].filter((id) => !freshIds.has(id))
      return withHistory(state, stampAsNew({ ...fresh, deleted: tomb(data, ...oldIds) }))
    }

    case 'applyMerge':
      return {
        data: action.data,
        past: [state.data, ...state.past].slice(0, MAX_HISTORY),
      }

    case 'ensureMonth': {
      const next = ensureMonth(data, action.monthId)
      return next === data ? state : withHistory(state, next)
    }

    case 'patchMonth': {
      const base = ensureMonth(data, action.monthId)
      return withHistory(state, {
        ...base,
        months: base.months.map((m) =>
          m.id === action.monthId ? { ...m, ...action.patch, updatedAt: nowIso() } : m,
        ),
      })
    }

    case 'addExpense': {
      const base = ensureMonth(data, action.expense.monthId)
      return withHistory(state, {
        ...base,
        expenses: [...base.expenses, { ...action.expense, id: uid('e'), updatedAt: nowIso() }],
      })
    }

    case 'importExpenses': {
      if (action.expenses.length === 0 && !action.settings) return state
      let base = data
      for (const id of new Set(action.expenses.map((e) => e.monthId))) base = ensureMonth(base, id)
      const now = nowIso()
      return withHistory(state, {
        ...base,
        expenses: [
          ...base.expenses,
          ...action.expenses.map((e) => ({ ...e, id: uid('e'), updatedAt: now })),
        ],
        settings: action.settings ? { ...base.settings, ...action.settings } : base.settings,
      })
    }

    case 'patchExpense':
      return withHistory(state, {
        ...data,
        expenses: data.expenses.map((e) =>
          e.id === action.id ? { ...e, ...action.patch, updatedAt: nowIso() } : e,
        ),
      })

    case 'renameLabel': {
      const next = renameLabelIn(data.expenses, action.from, action.to)
      // sin cambios, sin entrada en el historial de deshacer
      if (next.every((e, i) => e === data.expenses[i])) return state
      return withHistory(state, {
        ...data,
        // solo los que de verdad cambian se marcan: `updatedAt` es lo que
        // decide quien gana al sincronizar, y tocarlo de mas haria que este
        // documento pisara apuntes que no ha modificado
        expenses: next.map((e, i) => (e === data.expenses[i] ? e : { ...e, updatedAt: nowIso() })),
      })
    }

    case 'deleteExpense':
      return withHistory(state, {
        ...data,
        expenses: data.expenses.filter((e) => e.id !== action.id),
        deleted: tomb(data, action.id),
      })

    case 'addExtra': {
      const base = ensureMonth(data, action.monthId)
      return withHistory(state, {
        ...base,
        months: base.months.map((m) =>
          m.id === action.monthId
            ? { ...m, extras: [...m.extras, { ...action.extra, id: uid('x') }], updatedAt: nowIso() }
            : m,
        ),
      })
    }

    case 'patchExtra':
      return withHistory(state, {
        ...data,
        months: data.months.map((m) =>
          m.id === action.monthId
            ? {
                ...m,
                extras: m.extras.map((x) => (x.id === action.id ? { ...x, ...action.patch } : x)),
                updatedAt: nowIso(),
              }
            : m,
        ),
      })

    case 'deleteExtra':
      return withHistory(state, {
        ...data,
        months: data.months.map((m) =>
          m.id === action.monthId
            ? { ...m, extras: m.extras.filter((x) => x.id !== action.id), updatedAt: nowIso() }
            : m,
        ),
        deleted: tomb(data, action.id),
      })

    case 'copyFixed': {
      const src = getMonth(data, action.from)
      if (!src) return state
      const base = ensureMonth(data, action.to)
      const recurring = base.expenses
        .filter((e) => e.monthId === action.from && e.kind === 'recurring')
        .map((e) => ({ ...e, id: uid('e'), monthId: action.to, day: null }))
      const already = new Set(
        base.expenses
          .filter((e) => e.monthId === action.to && e.kind === 'recurring')
          .map((e) => `${e.categoryId}|${e.label.toLowerCase()}`),
      )
      return withHistory(state, {
        ...base,
        expenses: [
          ...base.expenses,
          ...recurring.filter((e) => !already.has(`${e.categoryId}|${e.label.toLowerCase()}`)),
        ],
        months: base.months.map((m) =>
          m.id === action.to
            ? {
                ...m,
                rentJpy: src.rentJpy,
                fxRate: src.fxRate,
                limitJpy: src.limitJpy,
                extras: m.extras.length ? m.extras : src.extras.map((x) => ({ ...x, id: uid('x') })),
              }
            : m,
        ),
      })
    }

    case 'upsertCategory': {
      const exists = data.categories.some((c) => c.id === action.category.id)
      const category = { ...action.category, updatedAt: nowIso() }
      return withHistory(state, {
        ...data,
        categories: exists
          ? data.categories.map((c) => (c.id === category.id ? category : c))
          : [...data.categories, category],
      })
    }

    case 'deleteCategory': {
      const remaining = data.categories.filter((c) => c.id !== action.id)
      const affected = data.expenses.filter((e) => e.categoryId === action.id)
      if (!affected.length) {
        // sin gastos que reasignar: se borra sin dejar nada detras
        return withHistory(state, { ...data, categories: remaining, deleted: tomb(data, action.id) })
      }

      // tiene gastos: en vez de perderlos, se mueven a "Otros" (se crea si
      // hace falta) para que sigan contando en Mes y Estadisticas. Un id fijo
      // evita duplicarla si se borra otra categoria mas tarde; si la propia
      // "Otros" se borra teniendo gastos, se recrea al momento para ellos.
      const hasOther = remaining.some((c) => c.id === OTHER_CATEGORY_ID)
      const t = translator(data.settings.lang)
      const at = nowIso()
      const categories = hasOther
        ? remaining
        : [
            ...remaining,
            {
              id: OTHER_CATEGORY_ID,
              name: t('category.other'),
              bucket: 'other',
              colorSlot: remaining.length % MAX_SLOTS,
              updatedAt: at,
            } satisfies Category,
          ]

      return withHistory(state, {
        ...data,
        categories,
        expenses: data.expenses.map((e) =>
          e.categoryId === action.id ? { ...e, categoryId: OTHER_CATEGORY_ID, updatedAt: at } : e,
        ),
        deleted: tomb(data, action.id),
      })
    }

    case 'moveCategory': {
      const i = data.categories.findIndex((c) => c.id === action.id)
      const j = i + action.dir
      if (i < 0 || j < 0 || j >= data.categories.length) return state
      const cats = [...data.categories]
      ;[cats[i], cats[j]] = [cats[j], cats[i]]
      return withHistory(state, { ...data, categories: cats })
    }

    case 'upsertSnapshot': {
      const exists = data.snapshots.some((s) => s.id === action.snapshot.id)
      const stamped = { ...action.snapshot, updatedAt: nowIso() }
      return withHistory(state, {
        ...data,
        snapshots: exists
          ? data.snapshots.map((s) => (s.id === action.snapshot.id ? stamped : s))
          : [...data.snapshots, stamped],
      })
    }

    case 'deleteSnapshot':
      return withHistory(state, {
        ...data,
        snapshots: data.snapshots.filter((s) => s.id !== action.id),
        deleted: tomb(data, action.id),
      })

    case 'patchSettings':
      return withHistory(state, { ...data, settings: { ...data.settings, ...action.patch } })

    // el estado de sincronizacion es local: no cuenta como cambio del
    // documento ni entra en el historial de deshacer
    case 'patchSync':
      return { ...state, data: { ...data, sync: { ...data.sync, ...action.patch } } }

    case 'undo': {
      const [prev, ...rest] = state.past
      if (!prev) return state
      return { data: prev, past: rest }
    }

    default:
      return state
  }
}

export interface Store {
  data: AppData
  dispatch: (a: Action) => void
  canUndo: boolean
  t: TFunc
  /** clave de la moneda secundaria activa */
  secondary: string
}

const StoreContext = createContext<Store | null>(null)

export function StoreProvider({ children, initial }: { children: ReactNode; initial?: AppData }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => ({
    data: initial ?? loadData(),
    past: [] as AppData[],
  }))

  // guardado diferido: escribir en cada pulsacion de tecla es innecesario
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => saveData(state.data), 250) as unknown as number
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [state.data])

  // copia de seguridad del dia, en IndexedDB y aparte de los datos. Se hace
  // tras un rato de calma y pisa la del dia, asi que acaba guardando la
  // ultima foto de cada dia sin escribir en cada tecla
  useEffect(() => {
    const id = setTimeout(() => void runDailyBackup(idbBackupStore(), state.data), 15000)
    return () => clearTimeout(id)
  }, [state.data])

  // guardar tambien al cerrar / cambiar de app (movil mata la pestana sin avisar)
  useEffect(() => {
    const flush = () => saveData(state.data)
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flush)
    }
  }, [state.data])

  // tema
  useEffect(() => {
    const el = document.documentElement
    if (state.data.settings.theme === 'system') el.removeAttribute('data-theme')
    else el.setAttribute('data-theme', state.data.settings.theme)
  }, [state.data.settings.theme])

  // idioma del documento (afecta a la particion de linea en japones)
  useEffect(() => {
    document.documentElement.lang = state.data.settings.lang
  }, [state.data.settings.lang])

  const t = useMemo(() => translator(state.data.settings.lang), [state.data.settings.lang])

  const value = useMemo<Store>(
    () => ({
      data: state.data,
      dispatch,
      canUndo: state.past.length > 0,
      t,
      secondary: state.data.settings.secondaryCurrency,
    }),
    [state.data, state.past.length, t],
  )

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
}

export function useStore(): Store {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('useStore debe usarse dentro de <StoreProvider>')
  return ctx
}

/** Mes seleccionado, sincronizado con el hash de la URL (#/2026-08). */
export function useCurrentMonth(): [string, (id: string) => void] {
  const { dispatch } = useStore()
  const fromHash = () => {
    const m = /(\d{4})-(\d{2})/.exec(window.location.hash)
    return m ? `${m[1]}-${m[2]}` : monthIdOf()
  }
  const [monthId, setMonthId] = useReducer(
    (_: string, next: string) => next,
    undefined,
    fromHash,
  )

  useEffect(() => {
    dispatch({ type: 'ensureMonth', monthId })
  }, [monthId, dispatch])

  const set = useCallback((id: string) => setMonthId(id), [])
  return [monthId, set]
}

export type { Action }
