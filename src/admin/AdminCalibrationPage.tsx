import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getCalibrationRegeneration,
  getCalibrationRun,
  getCalibrationRunPdf,
  getCalibrationRuns,
  startCalibrationRegeneration,
  type CalibrationRegenerationStatus,
  type CalibrationRunDetail,
  type CalibrationRunPage,
  type CalibrationRunSummary,
} from './admin-api'
import { useCenterAuth } from './center-auth-context'
import { formatDate, statusName } from './assessment-utils'
import { Icon } from './AdminPrimitives'
import { openPdfPreview, type PdfPreview } from './pdf-preview'
import './calibration.css'

function countLabel(value: number | null | undefined, nullLabel = 'Not recorded'): string {
  return value == null ? nullLabel : String(value)
}

function statusLabel(value: string | null | undefined): string {
  return value ? statusName(value) : 'Not recorded'
}

function combinedExampleLabel(value: string | null | undefined, scope: string): string {
  return value == null && scope === 'WHOLE_READING' ? 'Not applicable' : statusLabel(value)
}

function mergeRuns(current: CalibrationRunSummary[], incoming: CalibrationRunSummary[]): CalibrationRunSummary[] {
  const merged = new Map(current.map(run => [run.assessment_id, run]))
  for (const run of incoming) merged.set(run.assessment_id, run)
  return [...merged.values()]
}

function compareCalibrationRuns(left: CalibrationRunSummary, right: CalibrationRunSummary): number {
  return left.student.localeCompare(right.student)
    || left.run - right.run
    || right.generated_at.localeCompare(left.generated_at)
    || left.assessment_id.localeCompare(right.assessment_id)
}

function sameComparisonContext(left: CalibrationRunSummary, right: CalibrationRunSummary): boolean {
  return Boolean(left.student)
    && left.student === right.student
    && Boolean(left.source_batch_id)
    && left.source_batch_id === right.source_batch_id
    && Boolean(left.engine_build_sha256)
    && left.engine_build_sha256 === right.engine_build_sha256
    && left.passage_id === right.passage_id
    && left.passage_version === right.passage_version
    && left.passage_content_hash === right.passage_content_hash
    && left.scoring_policy_version === right.scoring_policy_version
    && left.report_version === right.report_version
}

function changedBandStatusItemCount(comparableRuns: CalibrationRunSummary[]): number {
  const outcomesByItem = new Map<string, Set<string>>()
  for (const run of comparableRuns) {
    for (const item of run.items) {
      const itemId = String(item.item_id)
      const outcomes = outcomesByItem.get(itemId) ?? new Set<string>()
      outcomes.add(JSON.stringify([item.band ?? null, item.status ?? null]) || '')
      outcomesByItem.set(itemId, outcomes)
    }
  }
  return [...outcomesByItem.values()].filter(outcomes => outcomes.size > 1).length
}

function readableScope(scope: string): string {
  return scope.replaceAll('_', ' ').toLowerCase().replace(/^./, character => character.toUpperCase())
}

export function CalibrationRunPicker({ runs, selectedRunId, onSelect }: {
  runs: CalibrationRunSummary[]
  selectedRunId: string
  onSelect: (id: string) => void
}) {
  return <label className="calibration-run-picker">
    <span>Saved run</span>
    <select value={selectedRunId} onChange={event => onSelect(event.currentTarget.value)}>
      {runs.map(run => <option key={run.assessment_id} value={run.assessment_id}>
        {run.student} — Run {run.run} ({formatDate(run.generated_at)})
      </option>)}
    </select>
  </label>
}

export function CalibrationPdfButton({ run }: { run: CalibrationRunSummary }) {
  const { session, updateSession } = useCenterAuth()
  const pending = useRef<{ controller: AbortController; preview: PdfPreview } | null>(null)
  const [viewing, setViewing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => () => {
    pending.current?.controller.abort()
    pending.current?.preview.close()
    pending.current = null
  }, [])

  async function viewPdf() {
    if (!session || pending.current) return
    setError('')
    let preview: PdfPreview | undefined
    const controller = new AbortController()
    try {
      preview = openPdfPreview(`Calibration · ${run.student} · Run ${run.run}`)
      pending.current = { controller, preview }
      setViewing(true)
      const pdf = await getCalibrationRunPdf(run.assessment_id, session, updateSession, controller.signal)
      if (!controller.signal.aborted) preview.show(pdf)
    } catch (cause) {
      if (!controller.signal.aborted) {
        preview?.close()
        setError(cause instanceof Error ? cause.message : 'The PDF could not be opened.')
      }
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null
        setViewing(false)
      }
    }
  }

  return <div className="calibration-pdf-action">
    <button className="admin-outline-button" type="button" disabled={!session || viewing}
      onClick={() => void viewPdf()} aria-label={`View PDF for ${run.student}, Run ${run.run} (opens in a new tab)`}>
      <Icon name="eye" /> {viewing ? 'Opening…' : 'View PDF'}
    </button>
    {error && <span className="admin-report-error" role="alert">{error}</span>}
  </div>
}

function RunMetric({ label, value, help }: { label: string; value: string; help: string }) {
  return <div className="calibration-metric">
    <span>{label}</span><strong>{value}</strong><small>{help}</small>
  </div>
}

/** Read-only inspection panel kept separate so saved comparison output is easy to verify. */
export function CalibrationRunAnalysis({
  run,
  compatibleRuns,
  detail,
  detailLoading,
  detailError,
  onRetryDetail,
  pdfAction,
}: {
  run: CalibrationRunSummary
  compatibleRuns: CalibrationRunSummary[]
  detail: CalibrationRunDetail | null
  detailLoading: boolean
  detailError: string
  onRetryDetail: () => void
  pdfAction?: React.ReactNode
}) {
  const [itemSelection, setItemSelection] = useState<{ runId: string; itemId: string } | null>(null)
  const runId = run.assessment_id
  const selectedItemId = itemSelection?.runId === runId
    && run.items.some(item => String(item.item_id) === itemSelection.itemId)
    ? itemSelection.itemId
    : String(run.items[0]?.item_id ?? '')
  const selectedItem = run.items.find(item => String(item.item_id) === selectedItemId)
  const comparedRuns = compatibleRuns.filter(candidate => sameComparisonContext(run, candidate)).sort(compareCalibrationRuns)
  const changedItemCount = changedBandStatusItemCount(comparedRuns)
  const itemComparisons = comparedRuns.flatMap(candidate => {
    const item = candidate.items.find(candidateItem => String(candidateItem.item_id) === selectedItemId)
    return item ? [{ run: candidate, item }] : []
  })
  const currentDetail = detail?.summary.assessment_id === runId ? detail : null
  const examples = currentDetail?.examples.filter(example => String(example.item_id) === selectedItemId) ?? []

  return <div className="calibration-analysis">
    <section className="admin-panel calibration-run-overview" aria-labelledby="calibration-run-heading">
      <div className="calibration-section-heading">
        <div>
          <p className="admin-eyebrow">SELECTED SAVED RUN</p>
          <h2 id="calibration-run-heading">{run.student || 'Unidentified student'}</h2>
          <p>Assessment <code>{run.assessment_id}</code> · Run {run.run}</p>
        </div>
        <div className="calibration-run-actions">
          <span className={`calibration-provenance-badge${run.not_independent ? ' is-caution' : ''}`}>
            {run.not_independent ? 'Non-independent evidence' : 'Saved calibration evidence'}
          </span>
          {pdfAction}
        </div>
      </div>
      <p className="calibration-evidence-note">
        {run.not_independent
          ? 'This saved run is evidence from its recorded source, not an independent validation sample or a live scoring rerun.'
          : 'This view reports the saved calibration snapshot. It changes only when you regenerate from saved results, which makes no Azure request.'}
      </p>
      <div className="calibration-metrics" aria-label="Unresolved counts by reading">
        <RunMetric label="Reading 1 unresolved" value={countLabel(run.r1_unresolved)} help="Saved reading-level unresolved count" />
        <RunMetric label="Reading 2 unresolved" value={countLabel(run.r2_unresolved)} help="Saved reading-level unresolved count" />
        <RunMetric label="Combined unresolved" value={countLabel(run.combined_unresolved)} help="Saved combined unresolved count" />
      </div>
      <dl className="calibration-provenance-grid">
        <div><dt>Source batch</dt><dd>{run.source_batch_id || 'Not recorded'}</dd></div>
        <div><dt>Source assessment</dt><dd>{run.source_assessment_id || 'Not recorded'}</dd></div>
        <div><dt>Engine build SHA-256</dt><dd>{run.engine_build_sha256 || 'Not recorded'}</dd></div>
        <div><dt>Passage</dt><dd>{run.passage_id} · version {run.passage_version}</dd></div>
        <div><dt>Passage content hash</dt><dd>{run.passage_content_hash}</dd></div>
        <div><dt>Scoring policy</dt><dd>{run.scoring_policy_version}</dd></div>
        <div><dt>Report version</dt><dd>{run.report_version}</dd></div>
        <div><dt>Generated</dt><dd>{formatDate(run.generated_at)}</dd></div>
      </dl>
    </section>

    <section className="admin-panel calibration-comparison" aria-labelledby="calibration-comparison-heading">
      <div className="calibration-section-heading">
        <div><h2 id="calibration-comparison-heading">Item comparison</h2>
          <p>Compare the same student across matching source batch, engine build, passage content, scoring policy, and report version.</p></div>
        <div className="calibration-comparison-stats">
          <span className="calibration-loaded-label">{comparedRuns.length} compatible loaded {comparedRuns.length === 1 ? 'run' : 'runs'}</span>
          <span className="calibration-changed-count"><strong>{changedItemCount}</strong> {changedItemCount === 1 ? 'item' : 'items'} with changed band or status</span>
        </div>
      </div>
      {selectedItem ? <div className="calibration-item-layout">
        <ul className="calibration-item-list" aria-label="Comparison items" role="list">
          {run.items.map(item => <li key={item.item_id}>
            <button type="button" aria-pressed={String(item.item_id) === selectedItemId}
              onClick={() => setItemSelection({ runId, itemId: String(item.item_id) })}>
              <strong>Item {item.item_id}</strong><span>{item.band || 'No band'}</span>
            </button>
          </li>)}
        </ul>
        <div className="calibration-item-detail">
          <div className="calibration-item-summary">
            <div><span>Item {selectedItem.item_id}</span><strong>{selectedItem.band || 'No band recorded'}</strong></div>
            <span className="calibration-outcome">{statusLabel(selectedItem.status)}</span>
          </div>
          <div className="calibration-table-scroll">
            <table className="calibration-table">
              <thead><tr><th scope="col">Run</th><th scope="col">Band</th><th scope="col">Status</th><th scope="col">R1 unresolved</th><th scope="col">R2 unresolved</th><th scope="col">Combined unresolved</th></tr></thead>
              <tbody>{itemComparisons.map(({ run: candidate, item }) => <tr key={candidate.assessment_id}>
                <th scope="row" title={candidate.assessment_id}>Run {candidate.run}</th>
                <td>{item.band || 'Not recorded'}</td>
                <td><span className="calibration-outcome">{statusLabel(item.status)}</span></td>
                <td>{countLabel(item.r1_unresolved)}</td>
                <td>{countLabel(item.r2_unresolved)}</td>
                <td>{countLabel(item.combined_unresolved)}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="calibration-comparison-note">Only runs for this student currently loaded on this page are included; source batch, engine build, passage content, and scoring policy match.</p>
        </div>
      </div> : <p className="calibration-inline-empty">This run has no saved item summaries.</p>}
    </section>

    <section className="admin-panel calibration-examples" aria-labelledby="calibration-examples-heading">
      <div className="calibration-section-heading">
        <div><h2 id="calibration-examples-heading">Saved example outcomes</h2>
          <p>Exact source examples and their recorded reading-level and combined outcomes for Item {selectedItemId || '—'}.</p></div>
      </div>
      {detailLoading ? <p className="calibration-state" role="status">Loading saved examples…</p> : null}
      {detailError ? <p className="admin-error-banner" role="alert">{detailError} <button type="button" className="calibration-text-button" onClick={onRetryDetail}>Retry</button></p> : null}
      {!detailLoading && !detailError && currentDetail && !examples.length
        ? <p className="calibration-inline-empty">No saved examples are recorded for this item.</p> : null}
      {examples.length ? <div className="calibration-example-list">
        {examples.map((example, index) => <article className="calibration-example" key={`${example.item_id}-${example.example_id}-${index}`}>
          <div className="calibration-example-copy">
            <div className="calibration-example-meta"><strong>Example {example.example_id}</strong>
              <span>Reference line {example.human_line_number == null ? '—' : example.human_line_number}</span>
              <span>{readableScope(example.scope)} scope</span></div>
            <p className="calibration-example-text">{example.source_text}</p>
          </div>
          <dl className="calibration-example-outcomes">
            <div><dt>Combined</dt><dd>{combinedExampleLabel(example.combined_status, example.scope)}</dd></div>
            <div><dt>Reading 1 · engine</dt><dd>{statusLabel(example.r1_engine_status)}</dd></div>
            <div><dt>Reading 1 · effective</dt><dd>{statusLabel(example.r1_effective_status)}</dd></div>
            <div><dt>Reading 2 · engine</dt><dd>{statusLabel(example.r2_engine_status)}</dd></div>
            <div><dt>Reading 2 · effective</dt><dd>{statusLabel(example.r2_effective_status)}</dd></div>
          </dl>
        </article>)}
      </div> : null}
    </section>
  </div>
}

const REGENERATION_POLL_MS = 3000

/** Rescores every saved run in place from its saved Azure results. No Azure request is made. */
export function CalibrationRegeneratePanel({ status, busy, error, confirming, onAsk, onCancel, onConfirm }: {
  status: CalibrationRegenerationStatus | null
  busy: boolean
  error: string
  confirming: boolean
  onAsk: () => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const inProgress = status?.in_progress ?? 0
  const failed = status?.failed ?? 0
  const total = status?.total ?? 0
  return <section className="admin-panel calibration-regenerate" aria-labelledby="calibration-regenerate-heading">
    <div className="calibration-section-heading">
      <div>
        <h2 id="calibration-regenerate-heading">Regenerate from saved results</h2>
        <p>Rescores {total ? `all ${total} saved runs` : 'the saved runs'} in place with the current engine, using the Azure responses already stored in the database. No Azure request is made. Each run is hidden while it is rescored, then re-pinned to the new report and engine build.</p>
      </div>
      {confirming
        ? <div className="calibration-regenerate-actions">
          <button type="button" className="admin-primary-button" onClick={onConfirm} disabled={busy}>Confirm regenerate</button>
          <button type="button" className="admin-outline-button" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
        : <button type="button" className="admin-outline-button" onClick={onAsk} disabled={busy || inProgress > 0 || !status}>
          {inProgress > 0 ? 'Regenerating…' : failed > 0 ? 'Retry regeneration' : 'Regenerate calibration'}
        </button>}
    </div>
    {confirming ? <p className="calibration-evidence-note" role="alert">
      This replaces the saved reports for {total || 'all'} runs with reports from the current engine and changes their recorded engine build. The previous reports are not kept.
    </p> : null}
    {inProgress > 0 ? <p className="calibration-state" role="status">{inProgress} {inProgress === 1 ? 'run is' : 'runs are'} being rescored…</p> : null}
    {failed > 0 ? <p className="admin-error-banner" role="alert">{failed} {failed === 1 ? 'run' : 'runs'} could not be regenerated and stay hidden until a retry succeeds.</p> : null}
    {error ? <p className="admin-error-banner" role="alert">{error}</p> : null}
    {status?.last_regenerated_at ? <p className="calibration-comparison-note">Last regenerated {formatDate(status.last_regenerated_at)} · engine build <code>{status.engine_build_sha256}</code></p> : null}
  </section>
}

export function AdminCalibrationPage() {
  const { session, updateSession } = useCenterAuth()
  const [runs, setRuns] = useState<CalibrationRunSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [after, setAfter] = useState<string | undefined>(undefined)
  const [runLoading, setRunLoading] = useState(true)
  const [runError, setRunError] = useState('')
  const [runAttempt, setRunAttempt] = useState(0)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [detailRequest, setDetailRequest] = useState<{
    assessmentId: string
    value: CalibrationRunDetail | null
    loading: boolean
    error: string
  } | null>(null)
  const [detailAttempt, setDetailAttempt] = useState(0)
  const [regeneration, setRegeneration] = useState<CalibrationRegenerationStatus | null>(null)
  const [regenerationBusy, setRegenerationBusy] = useState(false)
  const [regenerationError, setRegenerationError] = useState('')
  const [confirmingRegeneration, setConfirmingRegeneration] = useState(false)
  const [regenerationPoll, setRegenerationPoll] = useState(0)
  const wasRegenerating = useRef(false)

  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    getCalibrationRegeneration(session, updateSession, controller.signal)
      .then(value => { if (!controller.signal.aborted) setRegeneration(value) })
      .catch(cause => {
        if (!controller.signal.aborted) setRegenerationError(cause instanceof Error ? cause.message : 'Regeneration status could not be loaded.')
      })
    return () => controller.abort()
  }, [session, updateSession, regenerationPoll])

  const regenerating = (regeneration?.in_progress ?? 0) > 0
  useEffect(() => {
    if (regenerating) {
      wasRegenerating.current = true
      const timer = window.setTimeout(() => setRegenerationPoll(value => value + 1), REGENERATION_POLL_MS)
      return () => window.clearTimeout(timer)
    }
    if (wasRegenerating.current) {
      wasRegenerating.current = false
      refresh()
    }
  }, [regenerating, regenerationPoll]) // eslint-disable-line react-hooks/exhaustive-deps

  function confirmRegeneration() {
    if (!session) return
    setRegenerationBusy(true)
    setRegenerationError('')
    startCalibrationRegeneration(session, updateSession)
      .then(() => { setConfirmingRegeneration(false); setRegenerationPoll(value => value + 1) })
      .catch(cause => setRegenerationError(cause instanceof Error ? cause.message : 'Regeneration could not be started.'))
      .finally(() => setRegenerationBusy(false))
  }

  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    getCalibrationRuns(session, updateSession, after, controller.signal)
      .then((page: CalibrationRunPage) => {
        if (controller.signal.aborted) return
        setRunError('')
        setRuns(current => after ? mergeRuns(current, page.runs) : page.runs)
        setNextCursor(page.next_cursor ?? null)
      })
      .catch(cause => {
        if (!controller.signal.aborted) setRunError(cause instanceof Error ? cause.message : 'Calibration runs could not be loaded.')
      })
      .finally(() => { if (!controller.signal.aborted) setRunLoading(false) })
    return () => controller.abort()
  }, [session, updateSession, after, runAttempt])

  const sortedRuns = useMemo(() => [...runs].sort(compareCalibrationRuns), [runs])
  const selectedRun = sortedRuns.find(run => run.assessment_id === selectedRunId) ?? sortedRuns[0] ?? null
  const compatibleRuns = selectedRun ? runs.filter(run => sameComparisonContext(selectedRun, run)) : []
  const detailAssessmentId = selectedRun?.assessment_id ?? null
  const currentDetailRequest = detailRequest?.assessmentId === detailAssessmentId ? detailRequest : null
  const detail = currentDetailRequest?.value ?? null
  const detailLoading = Boolean(selectedRun && (!currentDetailRequest || currentDetailRequest.loading))
  const detailError = currentDetailRequest?.error ?? ''
  const listLoading = Boolean(session && runLoading)

  useEffect(() => {
    if (!session || !detailAssessmentId) return
    const controller = new AbortController()
    getCalibrationRun(session, updateSession, detailAssessmentId, controller.signal)
      .then(value => {
        if (!controller.signal.aborted) setDetailRequest({ assessmentId: detailAssessmentId, value, loading: false, error: '' })
      })
      .catch(cause => {
        if (!controller.signal.aborted) setDetailRequest({
          assessmentId: detailAssessmentId,
          value: null,
          loading: false,
          error: cause instanceof Error ? cause.message : 'Saved calibration examples could not be loaded.',
        })
      })
    return () => controller.abort()
  }, [session, updateSession, detailAssessmentId, detailAttempt])

  function refresh() {
    setRuns([])
    setNextCursor(null)
    setAfter(undefined)
    setSelectedRunId(null)
    setRunError('')
    setRunLoading(true)
    setRunAttempt(value => value + 1)
  }

  function retryRuns() {
    setRunError('')
    setRunLoading(true)
    setRunAttempt(value => value + 1)
  }

  function loadMoreRuns() {
    if (!nextCursor || runLoading) return
    if (!selectedRunId && selectedRun) setSelectedRunId(selectedRun.assessment_id)
    setRunError('')
    setRunLoading(true)
    setAfter(nextCursor)
  }

  function retryDetail() {
    if (!selectedRun) return
    setDetailRequest({ assessmentId: selectedRun.assessment_id, value: null, loading: true, error: '' })
    setDetailAttempt(value => value + 1)
  }

  const hasMore = Boolean(nextCursor)
  const moreLoading = runLoading && after !== undefined

  return <main className="admin-page calibration-page">
    <section className="admin-page-heading">
      <div><p className="admin-eyebrow">ADMINISTRATION</p><h1>Calibration runs</h1>
        <p>Review saved calibration evidence, compare compatible run outcomes, and inspect exact examples. Source audio and Azure responses are never changed.</p></div>
      <button type="button" className="admin-outline-button" onClick={refresh} disabled={!session || runLoading}>
        {runLoading ? 'Loading…' : 'Refresh runs'}
      </button>
    </section>

    <aside className="calibration-page-notice" aria-label="Calibration evidence note">
      <span className="calibration-notice-mark" aria-hidden="true">i</span>
      <p><strong>Saved evidence is not automatically independent.</strong> A run marked non-independent reflects saved source evidence, not an independent validation sample. Comparisons use only compatible runs already loaded here.</p>
    </aside>

    <CalibrationRegeneratePanel status={regeneration} busy={regenerationBusy} error={regenerationError}
      confirming={confirmingRegeneration} onAsk={() => setConfirmingRegeneration(true)}
      onCancel={() => setConfirmingRegeneration(false)} onConfirm={confirmRegeneration} />

    <section className="admin-panel calibration-run-list" aria-labelledby="calibration-list-heading">
      <div className="calibration-list-heading">
        <div><h2 id="calibration-list-heading">Saved runs</h2>
          <p>{runs.length} loaded {runs.length === 1 ? 'run' : 'runs'}{nextCursor ? ' · more available' : ''}</p></div>
        {selectedRun && <CalibrationRunPicker runs={sortedRuns} selectedRunId={selectedRun.assessment_id} onSelect={setSelectedRunId} />}
      </div>
      {runError ? <p className="admin-error-banner" role="alert">{runError} <button type="button" className="calibration-text-button" onClick={retryRuns}>Retry</button></p> : null}
      {!session ? <p className="calibration-state" role="status">Sign in to view saved calibration runs.</p> : null}
      {listLoading && !runs.length ? <p className="calibration-state" role="status">Loading saved calibration runs…</p> : null}
      {session && !listLoading && !runError && !runs.length ? <div className="calibration-empty">
        <h3>No saved calibration runs</h3><p>Calibration evidence will appear here when saved runs are available.</p>
      </div> : null}
      {hasMore && !(runError && after !== undefined) && <div className="calibration-list-footer">
        <button type="button" className="admin-outline-button" disabled={runLoading}
          onClick={loadMoreRuns}>{moreLoading ? 'Loading…' : 'Load more runs'}</button>
      </div>}
    </section>

    {selectedRun ? <CalibrationRunAnalysis run={selectedRun} compatibleRuns={compatibleRuns} detail={detail}
      detailLoading={detailLoading} detailError={detailError} onRetryDetail={retryDetail}
      pdfAction={<CalibrationPdfButton key={selectedRun.assessment_id} run={selectedRun} />} /> : null}
  </main>
}
