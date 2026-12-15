import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { LANGS } from '../lib/i18n'
import {
  clearData,
  daysSince,
  deserialize,
  exportFileName,
  lastExportAt,
  markExported,
  serialize,
  storageSize,
} from '../lib/storage'
import { categoryLabel, cycleStart, netWorthMonthly, snapshotSeries } from '../lib/calc'
import { fmtDate, fmtMonth, fmtNumber, parseAmount } from '../lib/format'
import { MAX_SLOTS, seriesVar } from '../lib/palette'
import type { Bucket, Category, Lang, ThemePref } from '../lib/types'
import {
  Button,
  Card,
  ConfirmButton,
  Field,
  Icon,
  IconButton,
  NumberInput,
  Segmented,
  Select,
  TextInput,
} from '../components/ui'
import { ImportDialog } from './ImportDialog'
import { ImportCsvDialog } from './ImportCsvDialog'
import { SyncCard } from './SyncCard'
import { HouseholdCard } from './HouseholdCard'
import { uid } from '../lib/id'
import { idbBackupStore, type BackupMeta } from '../lib/backup'
import { monthIdOf } from '../lib/defaults'
import { fetchFxRate } from '../lib/fx'
import { Toggle } from '../components/ui'

function CategoryRow({ category }: { category: Category }) {
  const { dispatch, data, t } = useStore()
  const lang = data.settings.lang
  const patch = (p: Partial<Category>) =>
    dispatch({ type: 'upsertCategory', category: { ...category, ...p } })
  const used = data.expenses.filter((e) => e.categoryId === category.id).length
  const label = categoryLabel(category, lang)
  // en japones se edita nameJa si ya tiene uno (las 5 por defecto, del Excel
  // original), para no pisar el nombre en el otro idioma; si no tiene, se
  // edita name como siempre (categoria propia, sin traduccion aparte)
  const nameField = lang === 'ja' && category.nameJa ? ('nameJa' as const) : ('name' as const)

  return (
    <li className="flex flex-wrap items-center gap-1.5 border-b border-hairline py-2 last:border-0">
      <span
        aria-hidden="true"
        className="h-3 w-3 shrink-0 rounded-[2px]"
        style={{ background: seriesVar(category.colorSlot) }}
      />
      <TextInput
        value={label}
        onChange={(e) => patch({ [nameField]: e.target.value })}
        className="min-w-[9rem] flex-1"
        aria-label={t('fields.name')}
      />
      <Select
        value={category.bucket}
        ariaLabel={t('settings.bucket')}
        onChange={(v) => patch({ bucket: v as Bucket })}
        options={[
          { value: 'daily', label: t('settings.bucket.daily') },
          { value: 'other', label: t('settings.bucket.other') },
        ]}
        className="w-[7.5rem] shrink-0"
      />
      <Select
        value={String(category.colorSlot)}
        ariaLabel={t('settings.color')}
        onChange={(v) => patch({ colorSlot: Number(v) })}
        options={Array.from({ length: MAX_SLOTS }, (_, i) => ({ value: String(i), label: `${i + 1}` }))}
        className="w-[4.5rem] shrink-0"
      />
      <NumberInput
        value={category.limitJpy ?? ''}
        placeholder={t('cat.limitNone')}
        aria-label={`${t('cat.limit')}: ${label}`}
        onChange={(e) => {
          const n = parseAmount(e.target.value)
          patch({ limitJpy: n === null || n <= 0 ? undefined : n })
        }}
        className="w-[7rem] shrink-0"
      />
      <IconButton
        label="↑"
        className="h-8 w-8 shrink-0"
        onClick={() => dispatch({ type: 'moveCategory', id: category.id, dir: -1 })}
      >
        <span className="text-xs">↑</span>
      </IconButton>
      <IconButton
        label="↓"
        className="h-8 w-8 shrink-0"
        onClick={() => dispatch({ type: 'moveCategory', id: category.id, dir: 1 })}
      >
        <span className="text-xs">↓</span>
      </IconButton>
      <ConfirmButton
        confirmLabel={used ? t('category.deleteMovesTo', { n: used }) : `${t('action.delete')}?`}
        onConfirm={() => dispatch({ type: 'deleteCategory', id: category.id })}
      >
        <Icon name="trash" />
      </ConfirmButton>
    </li>
  )
}

export function SettingsView() {
  const { data, dispatch, t } = useStore()
  const lang = data.settings.lang
  // por si llega de una copia mas vieja que el campo (import, o fusion de sync)
  const defaultExtras = data.settings.defaultExtras ?? []
  const [importOpen, setImportOpen] = useState(false)
  const [csvOpen, setCsvOpen] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  // la meta y desde donde se cuenta: por si el documento viene de una copia
  // anterior a que existieran los modos
  const goalMode = data.settings.savingsGoalMode ?? 'target'
  const goalAnchor = data.settings.savingsGoalAnchor ?? 'rolling'
  const lastSnapshot = snapshotSeries(data).at(-1)
  const netWorthTodayJpy = lastSnapshot?.netJpy ?? 0
  // los meses con medida propia, para poder decir "cuento desde septiembre" en
  // vez de teclear a mano el patrimonio con el que arranco septiembre
  const cycles = netWorthMonthly(data, new Date(), data.settings.paydayOfMonth ?? 0)
  // el punto de partida en automatico: lo que habia al arrancar el mes de la
  // meta, sacado de las fotos. Solo si no se ha escrito uno a mano
  const goalStartLive =
    data.settings.savingsGoalStartJpy == null && data.settings.savingsGoalStartMonthId
      ? cycleStart(cycles, data.settings.savingsGoalStartMonthId)
      : null
  const startableMonths = cycles
    .filter((m) => m.measured && cycleStart(cycles, m.monthId) !== null)
    .map((m) => m.monthId)
    .reverse()

  // cuantos dias hace de la ultima copia manual a un fichero
  const [sinceExport, setSinceExport] = useState<number | null>(() => daysSince(lastExportAt()))

  // la lista de copias automaticas: se lee al abrir Ajustes y tras restaurar
  const [backups, setBackups] = useState<BackupMeta[]>([])
  const refreshBackups = () => {
    const store = idbBackupStore()
    if (!store) return
    void store.list().then((list) => setBackups([...list].sort((a, b) => b.id.localeCompare(a.id))))
  }
  useEffect(refreshBackups, [])

  const [fxBusy, setFxBusy] = useState(false)
  const [fxMsg, setFxMsg] = useState<string | null>(null)

  const updateFx = async () => {
    setFxBusy(true)
    setFxMsg(null)
    try {
      const r = await fetchFxRate(data.settings.secondaryCurrency)
      dispatch({
        type: 'patchSettings',
        patch: { defaultFxRate: r.rate, fxUpdatedAt: r.date || undefined },
      })
      setFxMsg(t('fx.updated', { date: r.date }))
    } catch {
      setFxMsg(t('fx.error'))
    } finally {
      setFxBusy(false)
    }
  }

  const doExport = () => {
    const blob = new Blob([serialize(data)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = exportFileName()
    a.click()
    URL.revokeObjectURL(url)
    markExported()
    setSinceExport(0)
  }

  /** Baja una copia automatica como fichero: es el mismo JSON que el export. */
  const downloadBackup = async (b: BackupMeta) => {
    const json = await idbBackupStore()?.read(b.id)
    if (!json) return setMsg(t('settings.backupFailed'))
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `kakeibo-${b.id.replace(/-/g, '')}.json`
    a.click()
    URL.revokeObjectURL(url)
    // bajar una copia automatica tambien saca el fichero del movil: cuenta
    markExported()
    setSinceExport(0)
  }

  const restoreBackup = async (b: BackupMeta) => {
    const json = await idbBackupStore()?.read(b.id)
    if (!json) return setMsg(t('settings.backupFailed'))
    try {
      dispatch({ type: 'replace', data: deserialize(json) })
      setMsg(t('settings.backupRestored', { date: fmtDate(b.id, lang) }))
    } catch {
      setMsg(t('settings.backupFailed'))
    }
  }

  const doImportJson = async (file: File) => {
    try {
      const text = await file.text()
      dispatch({ type: 'replace', data: deserialize(text) })
      setMsg(t('import.jsonDone'))
    } catch {
      setMsg(t('import.jsonError'))
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-base font-semibold text-ink">{t('settings.title')}</h1>

      <Card title={t('settings.appearance')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('settings.lang')}>
            <Select
              value={lang}
              onChange={(v) => dispatch({ type: 'patchSettings', patch: { lang: v as Lang } })}
              options={LANGS.map((l) => ({ value: l.id, label: l.label }))}
            />
          </Field>
          <Field label={t('settings.theme')}>
            <Segmented<ThemePref>
              value={data.settings.theme}
              onChange={(v) => dispatch({ type: 'patchSettings', patch: { theme: v } })}
              options={[
                { id: 'system', label: t('settings.theme.system') },
                { id: 'light', label: t('settings.theme.light') },
                { id: 'dark', label: t('settings.theme.dark') },
              ]}
            />
          </Field>
        </div>
      </Card>

      <Card title={t('settings.defaults')}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('fields.rent')}>
            <NumberInput
              value={data.settings.defaultRentJpy}
              onChange={(e) => {
                const n = parseAmount(e.target.value)
                if (n !== null) dispatch({ type: 'patchSettings', patch: { defaultRentJpy: n } })
              }}
            />
          </Field>
          <Field label={t('fields.limit')}>
            <NumberInput
              value={data.settings.defaultLimitJpy}
              onChange={(e) => {
                const n = parseAmount(e.target.value)
                if (n !== null) dispatch({ type: 'patchSettings', patch: { defaultLimitJpy: n } })
              }}
            />
          </Field>
          <Field label={t('fields.income')} hint={t('fields.incomeHint')}>
            <NumberInput
              value={data.settings.defaultIncomeJpy}
              onChange={(e) => {
                const n = parseAmount(e.target.value)
                if (n !== null) dispatch({ type: 'patchSettings', patch: { defaultIncomeJpy: n } })
              }}
            />
          </Field>
          <Field label={t('fields.payday')} hint={t('fields.paydayHint')}>
            <NumberInput
              value={data.settings.paydayOfMonth ?? 0}
              onChange={(e) => {
                const n = parseAmount(e.target.value)
                // 1-31, y 0 para "sin poner"
                if (n !== null) {
                  dispatch({
                    type: 'patchSettings',
                    patch: { paydayOfMonth: Math.max(0, Math.min(31, Math.round(n))) },
                  })
                }
              }}
            />
          </Field>
          <Field label={t('fields.fx')} hint={t('fields.fxHint')}>
            <NumberInput
              value={data.settings.defaultFxRate}
              onChange={(e) => {
                const n = parseAmount(e.target.value)
                if (n !== null) dispatch({ type: 'patchSettings', patch: { defaultFxRate: n } })
              }}
            />
          </Field>
          <Field label={t('common.secondary')}>
            <Select
              value={data.settings.secondaryCurrency}
              onChange={(v) =>
                dispatch({
                  type: 'patchSettings',
                  patch: { secondaryCurrency: v as 'EUR' | 'USD' | 'GBP' },
                })
              }
              options={[
                { value: 'EUR', label: 'EUR €' },
                { value: 'USD', label: 'USD $' },
                { value: 'GBP', label: 'GBP £' },
              ]}
            />
          </Field>
        </div>

        <div className="mt-4">
          <p className="mb-1 text-xs font-medium text-ink-2">{t('fields.extras')}</p>
          <p className="mb-2 text-[11px] text-muted">{t('settings.defaultExtrasHint')}</p>
          <ul className="space-y-1">
            {defaultExtras.map((x) => (
              <li key={x.id} className="flex items-center gap-1.5">
                <TextInput
                  value={x.label}
                  onChange={(e) =>
                    dispatch({
                      type: 'patchSettings',
                      patch: {
                        defaultExtras: defaultExtras.map((y) =>
                          y.id === x.id ? { ...y, label: e.target.value } : y,
                        ),
                      },
                    })
                  }
                  className="flex-1"
                />
                <NumberInput
                  value={x.amount}
                  onChange={(e) => {
                    const n = parseAmount(e.target.value)
                    if (n !== null)
                      dispatch({
                        type: 'patchSettings',
                        patch: {
                          defaultExtras: defaultExtras.map((y) =>
                            y.id === x.id ? { ...y, amount: n } : y,
                          ),
                        },
                      })
                  }}
                  className="w-[92px] shrink-0"
                />
                <IconButton
                  label={t('action.delete')}
                  onClick={() =>
                    dispatch({
                      type: 'patchSettings',
                      patch: { defaultExtras: defaultExtras.filter((y) => y.id !== x.id) },
                    })
                  }
                  className="h-9 w-9 shrink-0"
                >
                  <Icon name="trash" />
                </IconButton>
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            className="mt-1.5"
            onClick={() =>
              dispatch({
                type: 'patchSettings',
                patch: { defaultExtras: [...defaultExtras, { id: uid('x'), label: '', amount: 0 }] },
              })
            }
          >
            <Icon name="plus" />
            {t('action.add')}
          </Button>
        </div>
      </Card>

      <Card title={t('settings.goal')} hint={t('settings.goalHint')}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field label={t('goal.mode')}>
              <Segmented<'target' | 'save'>
                label={t('goal.mode')}
                value={goalMode}
                onChange={(v) => dispatch({ type: 'patchSettings', patch: { savingsGoalMode: v } })}
                options={[
                  { id: 'target', label: t('goal.mode.target') },
                  { id: 'save', label: t('goal.mode.save') },
                ]}
              />
            </Field>
            <Field label={t('goal.anchor')} className="min-w-0">
              <Segmented<'fixed' | 'rolling'>
                label={t('goal.anchor')}
                value={goalAnchor}
                onChange={(v) => dispatch({ type: 'patchSettings', patch: { savingsGoalAnchor: v } })}
                options={[
                  { id: 'fixed', label: t('goal.anchor.fixed') },
                  { id: 'rolling', label: t('goal.anchor.rolling') },
                ]}
              />
            </Field>
          </div>
          <p className="text-[11px] text-muted">
            {goalAnchor === 'fixed' ? t('goal.anchorFixedHint') : t('goal.anchorRollingHint')}
          </p>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={goalMode === 'save' ? t('goal.amountSave') : t('goal.amountTarget')}>
              <NumberInput
                value={data.settings.savingsGoalJpy}
                onChange={(e) => {
                  const n = parseAmount(e.target.value)
                  if (n !== null) dispatch({ type: 'patchSettings', patch: { savingsGoalJpy: n } })
                }}
              />
            </Field>
            <Field
              label={t('fields.goalMonths')}
              hint={
                goalAnchor === 'fixed'
                  ? t('fields.goalMonthsHintFixed')
                  : t('fields.goalMonthsHint')
              }
            >
              <NumberInput
                value={data.settings.savingsGoalMonths}
                onChange={(e) => {
                  const n = parseAmount(e.target.value)
                  if (n !== null) dispatch({ type: 'patchSettings', patch: { savingsGoalMonths: n } })
                }}
              />
            </Field>
            {/* el punto de partida solo pinta algo si la meta se cuenta desde
                el dia en que se fijo */}
            {goalAnchor === 'fixed' && (
              <Field
                label={t('goal.start')}
                hint={
                  // con el punto de partida en automatico se dice de donde
                  // sale, para que se vea que no es un numero congelado
                  goalStartLive
                    ? t('goal.startLive', {
                        month: fmtMonth(data.settings.savingsGoalStartMonthId ?? monthIdOf(), lang),
                        date: goalStartLive.date ? fmtDate(goalStartLive.date, lang) : '',
                      })
                    : data.settings.savingsGoalStartMonthId
                      ? t('goal.startSetIn', {
                          month: fmtMonth(data.settings.savingsGoalStartMonthId, lang),
                        })
                      : t('goal.startNone')
                }
              >
                <div className="flex items-center gap-1.5">
                  <NumberInput
                    // redondeado tambien al leerlo: un valor con decimales
                    // guardado por una version anterior no tiene por que
                    // seguir viendose asi
                    value={
                      data.settings.savingsGoalStartJpy == null
                        ? ''
                        : Math.round(data.settings.savingsGoalStartJpy)
                    }
                    placeholder={
                      goalStartLive
                        ? fmtNumber(Math.round(goalStartLive.netJpy), lang)
                        : t('goal.startHint')
                    }
                    onChange={(e) => {
                      const n = parseAmount(e.target.value)
                      if (n !== null) {
                        dispatch({
                          type: 'patchSettings',
                          patch: {
                            savingsGoalStartJpy: Math.round(n),
                            savingsGoalStartMonthId:
                              data.settings.savingsGoalStartMonthId ?? monthIdOf(),
                            // escrita a mano no sale de ninguna foto, asi que
                            // no se puede decir con que se compara
                            savingsGoalStartDate: undefined,
                          },
                        })
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={() =>
                      dispatch({
                        type: 'patchSettings',
                        patch: {
                          savingsGoalStartJpy: Math.round(netWorthTodayJpy),
                          savingsGoalStartMonthId: monthIdOf(),
                          savingsGoalStartDate: lastSnapshot?.date,
                        },
                      })
                    }
                  >
                    {t('goal.startToday')}
                  </Button>
                </div>
                {/* el punto de partida de un mes es con lo que ARRANCA, o sea
                    el cierre del ciclo anterior: si no, un "cuento desde
                    septiembre" se deja fuera lo que se ahorro en septiembre */}
                {startableMonths.length > 0 && (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span className="text-[11px] text-muted">{t('goal.startFromMonth')}</span>
                    <Select
                      ariaLabel={t('goal.startFromMonth')}
                      value=""
                      onChange={(monthId) => {
                        if (cycleStart(cycles, monthId) === null) return
                        dispatch({
                          type: 'patchSettings',
                          patch: {
                            // solo el mes: la cifra se saca de las fotos cada
                            // vez, asi que corregir una foto vieja tambien
                            // corrige la meta. Guardarla aqui la congelaba
                            savingsGoalStartJpy: undefined,
                            savingsGoalStartMonthId: monthId,
                            savingsGoalStartDate: undefined,
                          },
                        })
                      }}
                      options={[
                        { value: '', label: t('goal.startPickMonth') },
                        ...startableMonths.map((monthId) => ({
                          value: monthId,
                          label: fmtMonth(monthId, lang),
                        })),
                      ]}
                    />
                  </div>
                )}
              </Field>
            )}
          </div>
        </div>
      </Card>

      <Card title={t('settings.categories')} hint={`${t('settings.bucket')} · ${t('settings.color')} · ${t('cat.limit')}`}>
        <ul>
          {data.categories.map((c) => (
            <CategoryRow key={c.id} category={c} />
          ))}
        </ul>
        <Button
          size="sm"
          className="mt-2"
          onClick={() =>
            dispatch({
              type: 'upsertCategory',
              category: {
                id: uid('c'),
                name: '',
                bucket: 'other',
                colorSlot: data.categories.length % MAX_SLOTS,
              },
            })
          }
        >
          <Icon name="plus" />
          {t('settings.addCategory')}
        </Button>
      </Card>

      <Card title={t('settings.automation')} hint={t('settings.autoFillHint')}>
        <div className="space-y-3">
          <Toggle
            checked={data.settings.autoFillFixed}
            onChange={(v) => dispatch({ type: 'patchSettings', patch: { autoFillFixed: v } })}
            label={t('settings.autoFill')}
          />
          <div>
            <Toggle
              checked={data.settings.autoFxRate}
              onChange={(v) => dispatch({ type: 'patchSettings', patch: { autoFxRate: v } })}
              label={t('settings.autoFx')}
            />
            <p className="mt-1 text-[11px] text-muted">{t('settings.autoFxHint')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={fxBusy} onClick={() => void updateFx()}>
              {t('fx.update')}
            </Button>
            {fxMsg && <span className="text-xs text-muted">{fxMsg}</span>}
          </div>
          <div>
            <Toggle
              checked={data.settings.autoDebtOnOverspend}
              onChange={(v) => dispatch({ type: 'patchSettings', patch: { autoDebtOnOverspend: v } })}
              label={t('settings.autoDebt')}
            />
            <p className="mt-1 text-[11px] text-muted">{t('settings.autoDebtHint')}</p>
            {data.settings.autoDebtOnOverspend && (
              <Field label={t('settings.autoDebtTarget')} className="mt-2 max-w-xs">
                <Select
                  value={data.settings.autoDebtTarget}
                  onChange={(v) =>
                    dispatch({
                      type: 'patchSettings',
                      patch: { autoDebtTarget: v as 'lastSnapshot' | 'newSnapshot' },
                    })
                  }
                  options={[
                    { value: 'lastSnapshot', label: t('settings.autoDebtTarget.last') },
                    { value: 'newSnapshot', label: t('settings.autoDebtTarget.new') },
                  ]}
                />
              </Field>
            )}
          </div>
        </div>
      </Card>

      <SyncCard />

      <HouseholdCard />

      <Card title={t('settings.data')} hint={t('settings.dataHint')}>
        {msg && <p className="mb-3 text-sm text-[var(--good-text)]">{msg}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={doExport}>
            <Icon name="download" />
            {t('action.export')}
          </Button>
          <Button variant="outline" onClick={() => fileRef.current?.click()}>
            <Icon name="upload" />
            {t('action.import')}
          </Button>
          <Button variant="primary" onClick={() => setImportOpen(true)}>
            {t('action.importXlsx')}
          </Button>
          <Button variant="primary" onClick={() => setCsvOpen(true)}>
            {t('csv.open')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void doImportJson(f)
              e.target.value = ''
            }}
          />
        </div>
        <p className="mt-3 text-xs text-muted">
          {t('settings.storage')}: {fmtNumber(storageSize() / 1024, lang, 1)} kB ·{' '}
          {data.expenses.length} {t('stats.count')} · {data.months.length} {t('stats.months')}
        </p>
        {/* el fichero es lo unico que depende de ti: si hace semanas que no
            sacas uno, conviene decirlo en voz alta */}
        <p
          className="mt-1 text-xs"
          style={{
            color: sinceExport === null || sinceExport > 30 ? 'var(--serious)' : 'var(--text-muted)',
          }}
        >
          {sinceExport === null
            ? t('settings.lastExportNever')
            : sinceExport === 0
              ? t('settings.lastExportToday')
              : sinceExport === 1
                ? t('settings.lastExportYesterday')
                : t('settings.lastExport', { n: sinceExport })}
        </p>
        <div className="mt-3 border-t border-hairline pt-3">
          <ConfirmButton
            size="md"
            confirmLabel={`${t('action.reset')} — ${t('action.confirm')}`}
            onConfirm={() => {
              clearData()
              dispatch({ type: 'resetAll' })
            }}
          >
            {t('action.reset')}
          </ConfirmButton>
          <p className="mt-1 text-xs text-muted">{t('settings.resetHint')}</p>
        </div>
      </Card>

      <Card title={t('settings.backups')} hint={t('settings.backupsHint')}>
        {backups.length === 0 ? (
          <p className="text-sm text-muted">{t('settings.backupsEmpty')}</p>
        ) : (
          <ul>
            {backups.map((b) => (
              <li
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline py-2 first:border-0"
              >
                <span className="min-w-0">
                  <span className="block text-sm text-ink">{fmtDate(b.id, lang)}</span>
                  <span className="block text-[11px] text-muted tabular-nums">
                    {fmtNumber(b.size / 1024, lang, 1)} kB
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => void downloadBackup(b)}>
                    <Icon name="download" />
                  </Button>
                  <ConfirmButton
                    variant="outline"
                    confirmLabel={`${t('settings.backupRestore')} — ${t('action.confirm')}`}
                    onConfirm={() => void restoreBackup(b)}
                  >
                    {t('settings.backupRestore')}
                  </ConfirmButton>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11px] text-muted">{t('settings.backupsNote')}</p>
      </Card>

      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      <ImportCsvDialog open={csvOpen} onClose={() => setCsvOpen(false)} />
    </div>
  )
}
