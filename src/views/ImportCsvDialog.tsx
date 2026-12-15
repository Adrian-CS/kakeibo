import { useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import {
  decodeCsv,
  draftsToExpenses,
  dropFutureMonths,
  guessMapping,
  markDuplicates,
  parseCsv,
  rowsToDrafts,
  ruleKey,
  stripBankRef,
  suggestCategoryId,
  summarize,
  type CsvMapping,
  type DraftRow,
} from '../lib/importCsv'
import { activeCategories, allLabels, categoryLabel, labelSuggestions } from '../lib/calc'
import { fmtJpy, fmtMonth } from '../lib/format'
import { Button, Field, Modal, Select, TextInput, Toggle } from '../components/ui'
import type { ImportSource, Settings } from '../lib/types'

type Step = 'file' | 'map' | 'review'

/** Columna -> opcion del desplegable, con el nombre de la cabecera si lo hay. */
function columnOptions(rows: string[][], headerRow: number, none: string) {
  const width = Math.max(0, ...rows.map((r) => r.length))
  const head = headerRow >= 0 ? rows[headerRow] : null
  const cols = Array.from({ length: width }, (_, i) => {
    const name = head?.[i]?.trim()
    return { value: String(i), label: name ? `${i + 1} · ${name}` : `${i + 1}` }
  })
  return [{ value: '-1', label: none }, ...cols]
}

export function ImportCsvDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, dispatch, t } = useStore()
  const lang = data.settings.lang
  const inputRef = useRef<HTMLInputElement>(null)
  const cats = activeCategories(data.categories)
  const sources = data.settings.importSources ?? []
  const rules = data.settings.importRules ?? []

  const [step, setStep] = useState<Step>('file')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [rows, setRows] = useState<string[][]>([])
  const [mapping, setMapping] = useState<CsvMapping | null>(null)
  const [twoColumns, setTwoColumns] = useState(false)
  const [sourceName, setSourceName] = useState('')
  const [remember, setRemember] = useState(true)
  /**
   * Las lineas que se quitan a mano y ADEMAS se marcan para no volver.
   * Quitar una linea casi siempre es "esta ya la tenia apuntada", que es
   * cosa de una vez; que el concepto no vuelva nunca es otra decision
   * distinta, y hay que tomarla a proposito.
   */
  const [never, setNever] = useState<Set<number>>(new Set())
  const [drafts, setDrafts] = useState<DraftRow[]>([])

  const reset = () => {
    setStep('file')
    setRows([])
    setMapping(null)
    setDrafts([])
    setNever(new Set())
    setError(null)
    setSourceName('')
  }

  const onFile = async (file: File) => {
    setBusy(true)
    setError(null)
    setDone(null)
    try {
      const text = decodeCsv(new Uint8Array(await file.arrayBuffer()))
      const parsed = parseCsv(text)
      if (parsed.length === 0) {
        setError(t('csv.noRows'))
        return
      }
      setRows(parsed)
      // si ya conocemos un origen con estas mismas columnas, se usa tal cual
      const guess = guessMapping(parsed)
      const saved = sources.find((s) => s.name === sourceName) ?? null
      const m: CsvMapping = saved
        ? { ...saved }
        : (guess ?? {
            headerRow: 0,
            date: 0,
            label: 1,
            amount: 2,
            amountOut: null,
            amountIn: null,
          })
      setMapping(m)
      setTwoColumns(m.amount === null)
      if (!guess && !saved) setError(t('csv.noMapping'))
      setStep('map')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** De las columnas a la lista de revision, ya con categoria propuesta. */
  const toReview = () => {
    if (!mapping) return
    const clean: CsvMapping = twoColumns
      ? { ...mapping, amount: null }
      : { ...mapping, amountOut: null, amountIn: null }
    const raw = dropFutureMonths(rowsToDrafts(rows, clean, rules))
    const withCategory = raw.map((d) =>
      d.categoryId ? d : { ...d, categoryId: suggestCategoryId(data, d.rawLabel) },
    )
    setDrafts(markDuplicates(data, withCategory))
    setMapping(clean)
    setStep('review')
  }

  const patchDraft = (line: number, patch: Partial<DraftRow>) => {
    setDrafts((ds) => ds.map((d) => (d.line === line ? { ...d, ...patch } : d)))
    if (patch.include === true)
      setNever((n) => {
        if (!n.has(line)) return n
        const next = new Set(n)
        next.delete(line)
        return next
      })
  }

  const toggleNever = (line: number, on: boolean) =>
    setNever((n) => {
      const next = new Set(n)
      if (on) next.add(line)
      else next.delete(line)
      return next
    })

  const summary = useMemo(() => summarize(drafts), [drafts])

  /**
   * Los conceptos que ya usas, para que escribir el nombre sea elegir de una
   * lista y no teclear: asi lo que llega del banco como ＳＥＩＹＵ ＭＩＮＡＭＩ
   * se queda guardado como el "Seiyu" que ya tienes, y no como un nombre
   * nuevo que luego habria que unir a mano. Una lista por categoria, mas una
   * con todo para las filas a las que todavia no les has puesto categoria.
   */
  const suggestions = useMemo(() => {
    const byCategory = new Map(cats.map((c) => [c.id, labelSuggestions(data, c.id)]))
    const all = [...allLabels(data)]
      .sort((a, b) => b.count - a.count)
      .slice(0, 40)
      .map((l) => l.label)
    return { byCategory, all }
    // cats sale de data, asi que data basta como dependencia
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])
  const savable = drafts.filter((d) => d.include && d.categoryId).length

  const doImport = () => {
    // el id lo pone la tienda, uno nuevo por apunte: el que trae el borrador
    // solo sirve para no repetir claves de React en la lista
    const expenses = draftsToExpenses(drafts, new Date().toISOString())
    if (expenses.length === 0) {
      setError(t('csv.nothing'))
      return
    }

    const settings: Partial<Settings> = {}

    if (remember) {
      // lo aprendido: que significa cada concepto del extracto. Se guarda lo
      // que el usuario deja en pantalla, incluido lo que descarta a mano
      const next = new Map(rules.map((r) => [r.key, r]))
      for (const d of drafts) {
        const key = ruleKey(d.rawLabel)
        if (!key) continue
        if (d.include && d.categoryId) {
          next.set(key, {
            key,
            categoryId: d.categoryId,
            label: d.label.trim() !== d.rawLabel.trim() ? d.label.trim() : undefined,
          })
        } else if (d.reason === null && never.has(d.line)) {
          // solo lo que se ha marcado a proposito para no volver a traer
          next.set(key, { key, skip: true })
        }
      }
      settings.importRules = [...next.values()]
    }

    const name = sourceName.trim()
    if (name && mapping) {
      const source: ImportSource = { name, ...mapping }
      settings.importSources = [...sources.filter((s) => s.name !== name), source]
    }

    dispatch({ type: 'importExpenses', expenses, settings })
    setDone(
      expenses.length === 1 ? t('csv.savedOne') : t('csv.saved', { n: String(expenses.length) }),
    )
    reset()
  }

  const colOptions = columnOptions(rows, mapping?.headerRow ?? -1, t('csv.colNone'))
  const setCol = (k: keyof CsvMapping, v: string) =>
    setMapping((m) => (m ? { ...m, [k]: Number(v) < 0 ? null : Number(v) } : m))

  return (
    <Modal
      open={open}
      onClose={() => {
        reset()
        setDone(null)
        onClose()
      }}
      title={t('csv.title')}
      footer={
        step === 'map' ? (
          <>
            <Button size="md" onClick={reset}>
              {t('csv.back')}
            </Button>
            <Button size="md" variant="primary" onClick={toReview}>
              {t('csv.next')}
            </Button>
          </>
        ) : step === 'review' ? (
          <>
            <Button size="md" onClick={() => setStep('map')}>
              {t('csv.back')}
            </Button>
            <Button size="md" variant="primary" onClick={doImport}>
              {t('csv.save', { n: String(savable) })}
            </Button>
          </>
        ) : undefined
      }
    >
      {done && <p className="mb-3 text-sm text-[var(--good-text)]">{done}</p>}
      {error && <p className="mb-3 text-sm text-[var(--critical)]">{error}</p>}

      {step === 'file' && (
        <>
          {sources.length > 0 && (
            <div className="mb-3">
              <Field label={t('csv.source')}>
                <Select
                  value={sourceName}
                  onChange={setSourceName}
                  options={[
                    { value: '', label: t('csv.sourceNew') },
                    ...sources.map((s) => ({ value: s.name, label: s.name })),
                  ]}
                />
              </Field>
            </div>
          )}
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-hairline bg-surface-2 px-4 py-8 text-sm text-ink-2"
          >
            <span>{busy ? t('csv.reading') : t('csv.drop')}</span>
            <span className="text-xs text-muted">.csv</span>
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onFile(f)
              e.target.value = ''
            }}
          />
          <p className="mt-3 text-xs text-muted">{t('csv.help')}</p>
        </>
      )}

      {step === 'map' && mapping && (
        <>
          <p className="mb-2 text-xs font-medium text-ink-2">{t('csv.columns')}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={t('csv.headerRow')}>
              <Select
                value={String(mapping.headerRow)}
                onChange={(v) => setMapping({ ...mapping, headerRow: Number(v) })}
                options={[
                  { value: '-1', label: t('csv.noHeader') },
                  ...rows.slice(0, 5).map((_, i) => ({ value: String(i), label: String(i + 1) })),
                ]}
              />
            </Field>
            <Field label={t('csv.colDate')}>
              <Select
                value={String(mapping.date)}
                onChange={(v) => setCol('date', v)}
                options={colOptions}
              />
            </Field>
            <Field label={t('csv.colLabel')}>
              <Select
                value={String(mapping.label)}
                onChange={(v) => setCol('label', v)}
                options={colOptions}
              />
            </Field>
            <Field label={t('csv.amountMode')}>
              <Select
                value={twoColumns ? 'two' : 'one'}
                onChange={(v) => setTwoColumns(v === 'two')}
                options={[
                  { value: 'one', label: t('csv.amountOne') },
                  { value: 'two', label: t('csv.amountTwo') },
                ]}
              />
            </Field>
            {twoColumns ? (
              <>
                <Field label={t('csv.colAmountOut')}>
                  <Select
                    value={String(mapping.amountOut ?? -1)}
                    onChange={(v) => setCol('amountOut', v)}
                    options={colOptions}
                  />
                </Field>
                <Field label={t('csv.colAmountIn')}>
                  <Select
                    value={String(mapping.amountIn ?? -1)}
                    onChange={(v) => setCol('amountIn', v)}
                    options={colOptions}
                  />
                </Field>
              </>
            ) : (
              <Field label={t('csv.colAmount')}>
                <Select
                  value={String(mapping.amount ?? -1)}
                  onChange={(v) => setCol('amount', v)}
                  options={colOptions}
                />
              </Field>
            )}
          </div>

          <p className="mt-3 mb-1 text-xs font-medium text-ink-2">{t('csv.preview')}</p>
          <div className="overflow-x-auto rounded-lg border border-hairline">
            <table className="w-full text-[11px] tabular-nums">
              <tbody>
                {rows.slice(0, 4).map((r, i) => (
                  <tr key={i} className="border-b border-hairline last:border-0">
                    {r.map((c, ci) => (
                      <td key={ci} className="max-w-[9rem] truncate px-1.5 py-1 text-ink-2">
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3">
            <Field label={t('csv.sourceName')}>
              <TextInput
                value={sourceName}
                placeholder={t('csv.sourceNamePlaceholder')}
                onChange={(e) => setSourceName(e.target.value)}
              />
            </Field>
          </div>
        </>
      )}

      {step === 'review' && (
        <>
          <p className="text-sm text-ink">
            {t('csv.summary', {
              n: String(summary.include),
              total: String(summary.total),
              jpy: fmtJpy(summary.totalJpy, lang),
            })}
          </p>
          <ul className="mt-1 mb-3 space-y-0.5 text-[11px] text-muted">
            {summary.months.length > 0 && (
              <li>
                {t('csv.month')}: {summary.months.map((m) => fmtMonth(m, lang)).join(' · ')}
              </li>
            )}
            {summary.needCategory > 0 && (
              <li style={{ color: 'var(--serious)' }}>
                {t('csv.needCategory', { n: String(summary.needCategory) })}
              </li>
            )}
            {summary.skipped.income > 0 && (
              <li>{t('csv.skipIncome', { n: String(summary.skipped.income) })}</li>
            )}
            {summary.skipped.cash > 0 && (
              <li>{t('csv.skipCash', { n: String(summary.skipped.cash) })}</li>
            )}
            {summary.skipped.transfer > 0 && (
              <li>{t('csv.skipTransfer', { n: String(summary.skipped.transfer) })}</li>
            )}
            {summary.skipped.duplicate > 0 && (
              <li>{t('csv.skipDuplicate', { n: String(summary.skipped.duplicate) })}</li>
            )}
            {summary.skipped.rule > 0 && (
              <li>{t('csv.skipRule', { n: String(summary.skipped.rule) })}</li>
            )}
          </ul>
          {summary.skipped.cash > 0 && (
            <p className="mb-3 text-[11px] text-muted">{t('csv.whyCash')}</p>
          )}

          <ul className="space-y-1.5">
            {drafts.map((d) => (
              <li
                key={d.line}
                className={`rounded-lg border border-hairline p-2 ${d.include ? '' : 'opacity-60'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {/* el numero de operacion que pega el banco delante no
                        le dice nada a nadie: ocupa media linea y hace que
                        todo parezca distinto */}
                    <p className="truncate text-sm text-ink">
                      {stripBankRef(d.rawLabel) || '—'}
                    </p>
                    <p className="text-[11px] text-muted">
                      {d.date} · {fmtJpy(d.amountJpy, lang)}
                      {d.reason && ` · ${t(`csv.why.${d.reason}` as 'csv.why.income')}`}
                    </p>
                  </div>
                  <Toggle
                    checked={d.include}
                    label=""
                    ariaLabel={t('csv.rowInclude', { label: d.rawLabel })}
                    onChange={(v) => patchDraft(d.line, { include: v })}
                  />
                </div>
                {!d.include && d.reason === null && (
                  <div className="mt-1.5">
                    <Toggle
                      checked={never.has(d.line)}
                      onChange={(v) => toggleNever(d.line, v)}
                      label={t('csv.never')}
                    />
                  </div>
                )}
                {d.include && (
                  <div className="mt-1.5 grid grid-cols-[1fr_auto] gap-1.5">
                    <TextInput
                      value={d.label}
                      onChange={(e) => patchDraft(d.line, { label: e.target.value })}
                      aria-label={`${t('csv.colLabel')}: ${d.rawLabel}`}
                      list={d.categoryId ? `csv-sug-${d.categoryId}` : 'csv-sug-all'}
                      className="w-full min-w-0"
                    />
                    <Select
                      value={d.categoryId ?? ''}
                      ariaLabel={t('csv.rowCategory', { label: d.rawLabel })}
                      onChange={(v) => patchDraft(d.line, { categoryId: v || null })}
                      options={[
                        { value: '', label: t('csv.colNone') },
                        ...cats.map((c) => ({ value: c.id, label: categoryLabel(c, lang) })),
                      ]}
                      className="w-[8.5rem] shrink-0"
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>

          {/* el desplegable que trae el navegador de serie: sale al escribir,
              lo pinta el sistema en movil y no hace falta nada mas */}
          <datalist id="csv-sug-all">
            {suggestions.all.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
          {cats.map((c) => (
            <datalist key={c.id} id={`csv-sug-${c.id}`}>
              {(suggestions.byCategory.get(c.id) ?? []).map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          ))}

          <div className="mt-3">
            <Toggle checked={remember} onChange={setRemember} label={t('csv.remember')} />
            {remember && <p className="mt-1 text-[11px] text-muted">{t('csv.neverHint')}</p>}
          </div>
        </>
      )}
    </Modal>
  )
}
