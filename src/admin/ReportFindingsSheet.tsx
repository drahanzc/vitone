import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssessmentResultDetails, RecoveryResponseView } from './admin-api'
import {
  azureWordResponsePreview, buildFindingRows, formatAudioWindow, buildItemRows, filterRows, findingsCsv, OMISSION_LABEL, readingCounts, STATUS_LABEL,
  type AzureWordResponse, type FindingRow, type ItemRow, type SheetStatus, type StatusFilter,
} from './report-sheet'
import './report-sheet.css'

type Data = Pick<AssessmentResultDetails, 'item_summaries' | 'non_perfect_items'> & Partial<Pick<AssessmentResultDetails, 'errors' | 'uncertainties' | 'recovery_decisions'>>
  & Partial<Pick<AssessmentResultDetails, 'errors' | 'uncertainties'>>

type RecoveryModalState = {
  itemId: number
  example: string
  readingNumber: number
  requestKey: string
  view: RecoveryResponseView | null
  error: string
}

type AzureRawModalState = {
  itemId: number
  example: string
  readingNumber: number
  responses: AzureWordResponse[]
}

const FILTERS: Array<{ id: StatusFilter; label: string; hint: string }> = [
  { id: 'all', label: 'All', hint: 'Every checklist example' },
  { id: 'error', label: 'Errors', hint: 'At least one reading is an Error' },
  { id: 'unresolved', label: 'Unresolved', hint: 'At least one reading is Unresolved' },
  { id: 'mixed', label: 'Readings differ', hint: 'The readings disagree' },
]

function Cell({ status, omitted = false }: { status: SheetStatus | null; omitted?: boolean }) {
  if (!status) return <td className="sheet-cell sheet-cell-none">—</td>
  return <td className={`sheet-cell sheet-cell-${status.toLowerCase().replaceAll('_', '-')}`}>
    {STATUS_LABEL[status]}
    {omitted ? <span className="sheet-omission" title="The student left this word out of the reading">{OMISSION_LABEL}</span> : null}
  </td>
}

function bandClass(band: string): string {
  return band === 'Perfect' || band === 'Good' ? 'correct' : band === 'Needs Improvement' || band === 'Unclear' ? 'error' : 'unresolved'
}

/** Spreadsheet-style view of the saved report: one row per checklist example, one column per reading. */
export type RecoverRequest = { reading_number: number; item_id: number; target_occurrence_id: string }

export function ReportFindingsSheet({ data, loading = false, error = '', onRecover, recovering = '', loadRecoveryResponse }: {
  data: Data | null; loading?: boolean; error?: string
  /** Runs Azure clip recovery for one finding; the report is rebuilt afterwards. */
  onRecover?: (request: RecoverRequest) => void
  /** `reading:item:target` of the finding being recovered, to disable its button. */
  recovering?: string
  /** Loads Azure's saved raw reply for one recovery clip (no Azure request). */
  loadRecoveryResponse?: (requestKey: string) => Promise<RecoveryResponseView>
}) {
  const [tab, setTab] = useState<'findings' | 'items'>('findings')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [azureModal, setAzureModal] = useState<AzureRawModalState | null>(null)
  const [recoveryModal, setRecoveryModal] = useState<RecoveryModalState | null>(null)

  function openRecoveryResponse(target: Pick<RecoveryModalState, 'itemId' | 'example' | 'readingNumber' | 'requestKey'>) {
    if (!loadRecoveryResponse) return
    setRecoveryModal({ ...target, view: null, error: '' })
    loadRecoveryResponse(target.requestKey)
      .then(view => setRecoveryModal(current => current?.requestKey === target.requestKey ? { ...current, view } : current))
      .catch(cause => setRecoveryModal(current => current?.requestKey === target.requestKey
        ? { ...current, error: cause instanceof Error ? cause.message : 'The recovery response could not be loaded.' } : current))
  }

  const rows = useMemo(() => data ? buildFindingRows(data) : [], [data])
  const items = useMemo(() => data ? buildItemRows(rows, data) : [], [rows, data])
  const readingNumbers = useMemo(
    () => [...new Set(rows.flatMap(row => row.readings.map(reading => reading.readingNumber)))].sort((a, b) => a - b),
    [rows],
  )
  const visible = useMemo(() => filterRows(rows, filter, query), [rows, filter, query])
  const selected = rows.find(row => row.key === selectedKey) ?? null

  function download() {
    const blob = new Blob([findingsCsv(visible, readingNumbers)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'report-findings.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  if (!data) {
    return <section className="report-sheet" aria-label="Report findings sheet" aria-busy={loading}>
      <p className="report-sheet-state" role="status">{error ? 'Report findings could not be loaded.' : 'Loading result details…'}</p>
    </section>
  }
  // Scoring is per reading: each reading of each example counts once; unresolved readings stay out of the percentage.
  const counts = readingCounts(rows)

  return <section className="report-sheet" aria-label="Report findings sheet" aria-busy={loading}>
    <div className="report-sheet-toolbar">
      <div className="report-sheet-filters" role="group" aria-label="Filter rows">
        {FILTERS.map(option => <button key={option.id} type="button" title={option.hint} aria-pressed={filter === option.id}
          disabled={tab !== 'findings'} onClick={() => setFilter(option.id)}>{option.label}</button>)}
      </div>
      <input className="report-sheet-search" type="search" placeholder="Search item or example" aria-label="Search checklist examples"
        value={query} onChange={event => setQuery(event.target.value)} disabled={tab !== 'findings'} />
      <button type="button" className="report-sheet-download" onClick={download} disabled={tab !== 'findings' || !visible.length}>Download CSV</button>
    </div>

    <div className="report-sheet-summary" aria-label="Reading results">
      <span className="sheet-pill sheet-cell-correct">{counts.CORRECT} correct</span>
      <span className="sheet-pill sheet-cell-error">{counts.ERROR} error</span>
      <span className="sheet-pill sheet-cell-unresolved">{counts.UNRESOLVED} unresolved</span>
      {counts.NOT_APPLICABLE ? <span className="sheet-pill sheet-cell-none">{counts.NOT_APPLICABLE} n/a</span> : null}
      <span className="report-sheet-count" title="Correct ÷ (correct + error) across both readings; unresolved readings are left out">
        {counts.CORRECT + counts.ERROR > 0 ? `${Math.round((counts.CORRECT / (counts.CORRECT + counts.ERROR)) * 100)}% correct` : ''}</span>
      <span className="report-sheet-count report-sheet-rows">{tab === 'findings' ? `${visible.length} of ${rows.length} rows` : `${items.length} items`}</span>
    </div>

    <div className="report-sheet-formula" aria-live="polite">
      {tab === 'findings' && selected ? <RowDetail row={selected} /> : <span className="report-sheet-hint">
        {tab === 'findings' ? 'Select a row to see its reasons and target IDs here.' : 'Per-reading counts for each item: correct ÷ (correct + error), unresolved readings left out.'}</span>}
    </div>

    <div className="report-sheet-scroll" role="region" tabIndex={0}
      aria-label={tab === 'findings' ? 'Checklist examples by reading' : 'Items and saved bands'}>
      {tab === 'findings'
        ? <FindingsTable rows={visible} readingNumbers={readingNumbers} selectedKey={selectedKey} onSelect={setSelectedKey} onRecover={onRecover} recovering={recovering} onOpenAzureRaw={setAzureModal} onOpenRecovery={loadRecoveryResponse ? openRecoveryResponse : undefined} />
        : <ItemsTable rows={items} />}
    </div>
    {tab === 'findings' && !visible.length ? <p className="report-sheet-state">{rows.length ? 'No rows match the filter.' : 'No checklist examples are available for this result.'}</p> : null}

    <div className="report-sheet-tabs" role="tablist" aria-label="Sheets">
      <button type="button" role="tab" aria-selected={tab === 'findings'} onClick={() => setTab('findings')}>Findings</button>
      <button type="button" role="tab" aria-selected={tab === 'items'} onClick={() => setTab('items')}>Items</button>
    </div>
    <AzureWordResponsesDialog state={azureModal} onClose={() => setAzureModal(null)} />
    <RecoveryResponseDialog state={recoveryModal} onClose={() => setRecoveryModal(null)} />
  </section>
}

function FindingsTable({ rows, readingNumbers, selectedKey, onSelect, onRecover, recovering, onOpenAzureRaw, onOpenRecovery }: {
  onRecover?: (request: RecoverRequest) => void
  recovering: string
  rows: FindingRow[]
  readingNumbers: number[]
  selectedKey: string | null
  onSelect: (key: string | null) => void
  onOpenAzureRaw: (state: AzureRawModalState) => void
  onOpenRecovery?: (target: Pick<RecoveryModalState, 'itemId' | 'example' | 'readingNumber' | 'requestKey'>) => void
}) {
  return <table className="report-sheet-table">
    <thead>
      <tr>
        <th className="sheet-gutter" scope="col" rowSpan={2} aria-label="Row" />
        <th className="sheet-sticky sheet-col-item" scope="col" rowSpan={2}>Item</th>
        <th className="sheet-sticky sheet-col-example" scope="col" rowSpan={2}>Example</th>
        <th scope="col" rowSpan={2} className="sheet-col-line">Line</th>
        <th scope="col" rowSpan={2} className="sheet-col-word">Word ID</th>
        {readingNumbers.map(n => <th key={n} scope="colgroup" colSpan={onRecover ? 3 : 2} className="sheet-group">Reading {n}</th>)}
      </tr>
      <tr>
        {readingNumbers.flatMap(n => [
          <th key={`${n}e`} scope="col" className="sheet-sub">Result</th>,
          <th key={`${n}r`} scope="col" className="sheet-sub sheet-col-reason">Reason</th>,
          ...(onRecover ? [<th key={`${n}a`} scope="col" className="sheet-sub">Recovery</th>] : []),
        ])}
      </tr>
    </thead>
    <tbody>{rows.map((row, index) => <tr key={row.key} aria-selected={row.key === selectedKey}
      className={[row.key === selectedKey ? 'is-selected' : '', index > 0 && rows[index - 1].itemId !== row.itemId ? 'is-group-start' : ''].filter(Boolean).join(' ') || undefined} onClick={() => onSelect(row.key === selectedKey ? null : row.key)}>
      <th className="sheet-gutter" scope="row">{index + 1}</th>
      <td className="sheet-sticky sheet-col-item" title={`${row.itemId}. ${row.itemLabel}`}><strong>{row.itemId}</strong> {row.itemLabel}</td>
      <td className="sheet-sticky sheet-col-example">{row.example}</td>
      <td className="sheet-col-line">{row.line ?? ''}</td>
      <td className="sheet-col-word">{row.wordId}</td>
      {readingNumbers.flatMap(n => {
        const reading = row.readings.find(entry => entry.readingNumber === n)
        return [
          <Cell key={`${n}e`} status={reading?.status ?? null} omitted={reading?.omitted} />,
          <td key={`${n}r`} className="sheet-col-reason" title={reading?.reason ?? ''}>
            <div className="sheet-reason-cell">
              <span className="sheet-reason-text">{reading?.reason ?? ''}</span>
              {reading?.azureWordResponses.length ? <button type="button" className="sheet-azure-raw"
                title="View Azure raw word response"
                onClick={event => {
                  event.stopPropagation()
                  onOpenAzureRaw({ itemId: row.itemId, example: row.example, readingNumber: n, responses: reading.azureWordResponses })
                }}>Azure raw</button> : null}
              {reading?.recoveryRequestKey && onOpenRecovery ? <button type="button" className="sheet-azure-raw sheet-recovery-raw"
                title="View Azure's saved response to the short recovery clip"
                onClick={event => {
                  event.stopPropagation()
                  onOpenRecovery({ itemId: row.itemId, example: row.example, readingNumber: n, requestKey: reading.recoveryRequestKey! })
                }}>Recovery raw</button> : null}
            </div>
          </td>,
          ...(onRecover ? [<td key={`${n}a`} className="sheet-col-action">{reading?.status === 'UNRESOLVED' && reading.targetIds[0]
            ? <button type="button" className="sheet-recover" title="Cut a short clip for this finding, ask Azure and update the report"
              disabled={recovering !== ''}
              onClick={event => { event.stopPropagation(); onRecover({ reading_number: n, item_id: row.itemId, target_occurrence_id: reading.targetIds[0] }) }}>
              {recovering === `${n}:${row.itemId}:${reading.targetIds[0]}` ? 'Running…' : 'Run recovery'}</button> : null}</td>] : []),
        ]
      })}
    </tr>)}</tbody>
  </table>
}

function ItemsTable({ rows }: { rows: ItemRow[] }) {
  return <table className="report-sheet-table">
    <thead><tr>
      <th className="sheet-gutter" scope="col" aria-label="Row" />
      <th className="sheet-sticky sheet-col-item" scope="col">Item</th>
      <th scope="col">Band</th><th scope="col">Correct</th><th scope="col">Error</th><th scope="col">Unresolved</th>
      <th scope="col" title="Reading results counted: each reading of each example">Readings</th><th scope="col" title="Correct ÷ (correct + error); unresolved left out">Score</th>
    </tr></thead>
    <tbody>{rows.map((row, index) => <tr key={row.itemId}>
      <th className="sheet-gutter" scope="row">{index + 1}</th>
      <td className="sheet-sticky sheet-col-item"><strong>{row.itemId}</strong> {row.label}</td>
      <td className={`sheet-cell sheet-cell-${bandClass(row.band)}`}>{row.band}</td>
      <td className="sheet-num">{row.correct}</td><td className="sheet-num">{row.error}</td><td className="sheet-num">{row.unresolved}</td>
      <td className="sheet-num">{row.examples}</td><td className="sheet-num">{row.percent == null ? '—' : `${row.percent}%`}</td>
    </tr>)}</tbody>
  </table>
}

function RowDetail({ row }: { row: FindingRow }) {
  return <div className="report-sheet-detail">
    <strong>Item {row.itemId} · “{row.example}”{row.line == null ? '' : ` · line ${row.line}`}</strong>
    {row.readings.map(reading => <div key={reading.readingNumber} className="report-sheet-detail-reading">
      <span className="report-sheet-detail-title">Reading {reading.readingNumber}</span>
      <span><b>{STATUS_LABEL[reading.status]}</b>{reading.omitted ? <> · <b className="sheet-omission-text">{OMISSION_LABEL}</b></> : null}{reading.reason ? ` — ${reading.reason}` : ''}</span>
      {reading.targetIds.map(id => <span key={id} className="report-sheet-detail-target"><code>{id}</code></span>)}
    </div>)}
  </div>
}

function RecoveryResponseDialog({ state, onClose }: { state: RecoveryModalState | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (state && !dialog.open) dialog.showModal()
    else if (!state && dialog.open) dialog.close()
  }, [state])

  const readingWindow = state?.view?.reading_window_100ns
  return <dialog ref={dialogRef} className="report-share-dialog sheet-azure-dialog" aria-labelledby="sheet-recovery-dialog-title"
    onClose={onClose} onClick={event => { if (event.target === dialogRef.current) onClose() }}>
    {state ? <>
      <div className="sheet-azure-dialog-header">
        <div>
          <h2 id="sheet-recovery-dialog-title">Azure recovery response</h2>
          <p>Item {state.itemId} · “{state.example}” · Reading {state.readingNumber}</p>
        </div>
        <button type="button" className="admin-outline-button" onClick={onClose}>Close</button>
      </div>
      {state.error ? <p className="admin-form-error" role="alert">{state.error}</p> : null}
      {!state.view && !state.error ? <p>Loading…</p> : null}
      {state.view ? <div className="sheet-azure-response-block">
        <small>Short clip{state.view.reference_text ? ` of “${state.view.reference_text}”` : ''}
          {readingWindow ? ` · ${formatAudioWindow(readingWindow)} into the reading` : ''} · request <code>{state.view.request_key.slice(0, 12)}</code></small>
        <pre className="sheet-azure-json">{JSON.stringify(state.view.raw_response, null, 2)}</pre>
      </div> : null}
    </> : null}
  </dialog>
}

function AzureWordResponsesDialog({ state, onClose }: { state: AzureRawModalState | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (state && !dialog.open) dialog.showModal()
    else if (!state && dialog.open) dialog.close()
  }, [state])

  return <dialog ref={dialogRef} className="report-share-dialog sheet-azure-dialog" aria-labelledby="sheet-azure-dialog-title"
    onClose={onClose} onClick={event => { if (event.target === dialogRef.current) onClose() }}>
    {state ? <>
      <div className="sheet-azure-dialog-header">
        <div>
          <h2 id="sheet-azure-dialog-title">Azure raw word response</h2>
          <p>Item {state.itemId} · “{state.example}” · Reading {state.readingNumber}</p>
        </div>
        <button type="button" className="admin-outline-button" onClick={onClose}>Close</button>
      </div>
      {state.responses.map(({ observed_word_index, alignment_status, response }) => {
        const preview = azureWordResponsePreview(response)
        return <div key={`${observed_word_index}:${alignment_status}`} className="sheet-azure-response-block">
          <small>Azure word index {observed_word_index} (zero-based) · {alignment_status === 'MATCHED' ? 'Matched word' : 'Possible match'}
            {preview.word ? ` · “${preview.word}”` : ''}{preview.readingWindow ? ` · ${preview.readingWindow} into the reading` : ''}</small>
          <pre className="sheet-azure-json">{JSON.stringify(response, null, 2)}</pre>
        </div>
      })}
    </> : null}
  </dialog>
}
