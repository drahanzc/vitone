import { useEffect, useRef, useState } from 'react'
import { getAssessmentResultDetails, getRecoveryAudio, getRecoveryPreflight, getRecoveryPreview, type AssessmentResultDetails, type CenterSession, type RecoveryPreflightReport, type RecoveryPreflightTarget } from './admin-api'
import { mergeResultDetailsPage, resultDetailKey as rowKey, resultFindingLocation, type RecoveryProgressEntry, type ResultDetailsWithRecoveryProgress } from './result-details-utils'
import type { PairedChecklist, PairedChecklistExample, PairedOutcome } from '../paired-checklist'

type Props = {
  assessmentId: string
  learnerReference: string
  session: CenterSession
  updateSession: (session: CenterSession | null) => void
}

type ErrorDetail = AssessmentResultDetails['errors'][number]
type UncertaintyDetail = AssessmentResultDetails['uncertainties'][number]
type RecoveryReplayDecision = NonNullable<AssessmentResultDetails['recovery_decisions']>[number]
type RecoveryAudioTiming = NonNullable<RecoveryReplayDecision['audio_timing']>
type Summary = AssessmentResultDetails['item_summaries'][number]
type ChecklistTargetDetail = NonNullable<Summary['target_details']>[number]
type NonPerfectItem = AssessmentResultDetails['non_perfect_items'][number]
type ChecklistExample = NonNullable<Summary['checklist_examples']>[number]
type DetectorFinding = (ErrorDetail & { outcome: 'ERROR' }) | UncertaintyDetail
type RecoveryPreflightState =
  | { status: 'loading' }
  | { status: 'loaded'; report: RecoveryPreflightReport }
  | { status: 'error' | 'stale'; message: string }
const recoveryPreflightLabels = {
  not_attempted: 'Not attempted',
  ineligible: 'Ineligible',
  unavailable: 'Media check unavailable',
} satisfies Record<RecoveryPreflightReport['targets'][number]['state'], string>
const ambiguousWordAlignment = 'target_word_alignment_ambiguous'

export function AssessmentResultDetailsPanel({ assessmentId, learnerReference, session, updateSession }: Props) {
  const [readingIndex, setReadingIndex] = useState<number | undefined>()

  return <section className="admin-panel admin-result-details-panel" aria-label={`Report findings for ${learnerReference}`}>
    <header className="admin-result-details-heading">
      <div><h2>Report findings · {learnerReference}</h2>
        <p>Review saved bands, checklist evidence, and detector findings for each reading.</p></div>
    </header>
    <ResultFindings key={`${assessmentId}:${readingIndex ?? 'all'}`} assessmentId={assessmentId} session={session} updateSession={updateSession}
      readingIndex={readingIndex} onReadingChange={setReadingIndex} />
  </section>
}

function ResultFindings({ assessmentId, session, updateSession, readingIndex, onReadingChange }: {
  assessmentId: string
  session: CenterSession
  updateSession: (session: CenterSession | null) => void
  readingIndex: number | undefined
  onReadingChange: (index: number | undefined) => void
}) {
  const [data, setData] = useState<ResultDetailsWithRecoveryProgress | null>(null)
  const [cursor, setCursor] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    getAssessmentResultDetails(assessmentId, session, updateSession, {
      readingIndex, cursor, includeUncertainties: true, includeAzureWordResponses: !cursor, signal: controller.signal,
    })
      .then(page => {
        if (controller.signal.aborted) return
        setData(current => cursor ? mergeResultDetailsPage(current, page) : page)
      })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Result details could not be loaded.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [assessmentId, session, updateSession, readingIndex, cursor, attempt])

  const readings = data?.readings.filter(reading => readingIndex === undefined || reading.reading_index === readingIndex) ?? []
  const available = readings.some(reading => reading.details_available)

  function refreshFindings() {
    setLoading(true)
    setError('')
    setCursor(undefined)
    setData(null)
    setAttempt(value => value + 1)
  }

  return (
    <>
      <div className="admin-result-details-toolbar">
        {data ? <div className="admin-result-details-filters" role="group" aria-label="Filter findings by reading">
          <button className="admin-outline-button" type="button" aria-pressed={readingIndex === undefined} onClick={() => onReadingChange(undefined)}>All readings</button>
          {data.readings.map(reading => <button className="admin-outline-button" type="button" key={reading.reading_index}
            aria-pressed={readingIndex === reading.reading_index} onClick={() => onReadingChange(reading.reading_index)}>Reading {reading.reading_index}</button>)}
        </div> : null}
        <button className="admin-outline-button" type="button" aria-label="Refresh report findings and recovery status"
          disabled={loading} onClick={refreshFindings}>{loading ? 'Refreshing…' : 'Refresh findings'}</button>
      </div>
      {readings.filter(reading => !reading.details_available).map(reading => <p className="admin-result-details-notice" key={reading.reading_index}>
        Reading {reading.reading_index}: detailed detector evidence is unavailable for this historical result. This does not mean the reading had no errors.
      </p>)}
      <div className="admin-result-details-scroll" aria-busy={loading}>
        <RecoveryProgress progress={data?.recovery_progress} readingIndex={readingIndex} />
        <RecoveryDecisions decisions={data?.recovery_decisions} readingIndex={readingIndex} summaries={data?.item_summaries}
          assessmentId={assessmentId} session={session} updateSession={updateSession} />
        <PairedChecklistSummary checklist={data?.paired_checklist} readingIndex={readingIndex} />
        {data ? <RecoveryPreflightControl key={`${assessmentId}:${readingIndex ?? 'all'}:${data.report_generated_at}`}
          assessmentId={assessmentId} readingIndex={readingIndex} reportGeneratedAt={data.report_generated_at}
          session={session} updateSession={updateSession} disabled={loading} /> : null}
        <ResultEvidenceSummary items={data?.non_perfect_items} summaries={data?.item_summaries ?? []} errors={data?.errors ?? []}
          uncertainties={data?.uncertainties ?? []} hasMoreFindings={Boolean(data?.next_cursor)} readingIndex={readingIndex}
          requiredReadingIndices={data?.readings.map(reading => reading.reading_index)} pairedChecklistPresent={Boolean(data?.paired_checklist)} loading={loading}
          error={error} available={available} />
        {data?.next_cursor && !error ? <button className="admin-outline-button" type="button" disabled={loading}
          onClick={() => { setLoading(true); setError(''); setCursor(data.next_cursor || undefined) }}>{loading ? 'Loading…' : 'Load more findings'}</button> : null}
      </div>
      <footer className="admin-result-details-footer">
        <p>Passage and sentence positions start at 1. Workbook lines follow the checklist.</p>
        {error ? <p className="admin-form-error" role="alert">{error} <button className="admin-outline-button" type="button" onClick={refreshFindings}>Reload details</button></p> : null}
      </footer>
    </>
  )
}

function RecoveryPreflightControl({ assessmentId, readingIndex, reportGeneratedAt, session, updateSession, disabled }: {
  assessmentId: string
  readingIndex: number | undefined
  reportGeneratedAt: string
  session: CenterSession
  updateSession: (session: CenterSession | null) => void
  disabled: boolean
}) {
  const [state, setState] = useState<RecoveryPreflightState | null>(null)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => {
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [])

  function checkClipContext() {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setState({ status: 'loading' })
    void getRecoveryPreflight(assessmentId, session, updateSession, { readingIndex, signal: controller.signal })
      .then(report => {
        if (controller.signal.aborted || controllerRef.current !== controller) return
        if (report.report_generated_at !== reportGeneratedAt) {
          setState({ status: 'stale', message: 'The report changed while clip context was being checked. Refresh findings before checking again.' })
          return
        }
        setState({ status: 'loaded', report })
      })
      .catch(() => {
        if (!controller.signal.aborted && controllerRef.current === controller) {
          setState({ status: 'error', message: 'Clip context could not be checked. Please try again.' })
        }
      })
      .finally(() => {
        if (controllerRef.current === controller) controllerRef.current = null
      })
  }

  return <div className="admin-recovery-preflight-control">
    <button className="admin-outline-button" type="button"
      aria-label="Check saved clip context" disabled={disabled || state?.status === 'loading' || state?.status === 'stale'}
      onClick={checkClipContext}>
      {state?.status === 'loading' ? 'Checking clip context…' : state?.status === 'stale' ? 'Refresh findings to check again' : 'Check clip context'}
    </button>
    {state ? <RecoveryPreflightCheck key={`${assessmentId}:${readingIndex ?? 'all'}:${state.status}:${state.status === 'loaded' ? state.report.report_generated_at : ''}`}
      state={state} assessmentId={assessmentId} readingIndex={readingIndex}
      session={session} updateSession={updateSession} /> : null}
  </div>
}

/** Renders the read-only planner's exact target locations and safe reasons. */
export function RecoveryPreflightCheck({ state, assessmentId, readingIndex, session, updateSession }: {
  state: RecoveryPreflightState
  assessmentId?: string
  readingIndex?: number
  session?: CenterSession
  updateSession?: (session: CenterSession | null) => void
}) {
  const [preview, setPreview] = useState<SourcePreviewState | null>(null)
  const activePreview = useRef<ActiveSourcePreview | null>(null)
  const reportGeneratedAt = state.status === 'loaded' ? state.report.report_generated_at : undefined

  useEffect(() => () => {
    const active = activePreview.current
    activePreview.current = null
    active?.controller.abort()
    if (active?.url) URL.revokeObjectURL(active.url)
  }, [assessmentId, readingIndex, reportGeneratedAt])

  function clearPreview() {
    const active = activePreview.current
    activePreview.current = null
    active?.controller.abort()
    if (active?.url) URL.revokeObjectURL(active.url)
  }

  function loadPreview(target: RecoveryPreflightTarget) {
    if (!assessmentId || !session || !updateSession || !reportGeneratedAt) return
    clearPreview()
    const targetKey = sourcePreviewTargetKey(target)
    const controller = new AbortController()
    activePreview.current = { controller }
    setPreview({ targetKey, loading: true })
    void getRecoveryPreview(assessmentId, session, updateSession, {
      readingIndex: target.reading_number,
      itemId: target.item_id,
      targetOccurrenceId: target.target_occurrence_id,
      reportGeneratedAt,
      signal: controller.signal,
    })
      .then(blob => {
        if (controller.signal.aborted || activePreview.current?.controller !== controller) return
        const url = URL.createObjectURL(blob)
        activePreview.current.url = url
        setPreview({ targetKey, loading: false, url })
      })
      .catch(cause => {
        if (controller.signal.aborted || activePreview.current?.controller !== controller) return
        setPreview({
          targetKey,
          loading: false,
          error: cause instanceof Error ? cause.message : 'Source audio preview could not be loaded.',
        })
      })
  }

  function togglePreview(target: RecoveryPreflightTarget) {
    const targetKey = sourcePreviewTargetKey(target)
    if (preview?.targetKey === targetKey && !preview.error) {
      clearPreview()
      setPreview(null)
      return
    }
    loadPreview(target)
  }

  return <section className="admin-checklist-evidence admin-recovery-preflight" aria-label="Clip context check" aria-live="polite">
    <h3>Clip context check</h3>
    {state.status === 'loading' ? <p role="status">Checking saved clip context…</p> : null}
    {state.status === 'error' || state.status === 'stale' ? <p className="admin-result-details-notice" role="status">{state.message}</p> : null}
    {state.status === 'loaded' && state.report.targets.length === 0
      ? <p>No eligible unresolved findings or pronunciation errors are available for this check.</p>
      : null}
    {state.status === 'loaded' && state.report.targets.length > 0 ? <ul className="admin-evidence-findings">
      {state.report.targets.map(target => {
        const targetKey = sourcePreviewTargetKey(target)
        const active = preview?.targetKey === targetKey ? preview : null
        return <li className="admin-evidence-finding" key={targetKey}>
          <strong>Reading {target.reading_number} · Item {target.item_id}</strong>
          <p>{target.source_text}</p>
          <small>{target.target_occurrence_id}</small>
          <span className="admin-evidence-status admin-evidence-unresolved">
            {recoveryPreflightLabels[target.state]}
          </span>
          <p>{target.reason}</p>
          <small>{recoveryBlockerLabel(target.original_blocker)}</small>
          {target.state === 'not_attempted' && assessmentId && session && updateSession && reportGeneratedAt ? <div className="admin-recovery-audio">
            <div className="admin-recovery-audio-player">
              <button className="admin-outline-button" type="button" onClick={() => togglePreview(target)}>
                {active?.loading ? 'Cancel source preview' : active?.url ? 'Close source preview' : active?.error ? 'Retry source preview' : 'Listen to source preview'}
              </button>
              {active?.error ? <button className="admin-outline-button" type="button" onClick={() => { clearPreview(); setPreview(null) }}>Close preview</button> : null}
            </div>
            {active?.loading ? <p role="status">Loading source audio preview…</p> : null}
            {active?.url ? <div className="admin-recovery-audio-player">
              <audio controls preload="metadata" src={active.url} aria-label={`Source audio preview for ${target.source_text}, Reading ${target.reading_number}`} />
            </div> : null}
            {active?.error ? <p className="admin-form-error" role="alert">{active.error}</p> : null}
          </div> : null}
        </li>
      })}
    </ul> : null}
  </section>
}

type SourcePreviewState = { targetKey: string; loading: boolean; url?: string; error?: string }
type ActiveSourcePreview = { controller: AbortController; url?: string }

function sourcePreviewTargetKey(target: RecoveryPreflightTarget): string {
  return JSON.stringify([target.reading_number, target.item_id, target.target_occurrence_id])
}

const recoveryProgressMessages: Record<RecoveryProgressEntry['state'], { label: string; description: string }> = {
  running: { label: 'Clip request reserved', description: 'The attempt has an active reservation; this does not confirm that Azure was reached.' },
  interrupted: { label: 'Clip request expired', description: 'The request expired before a response was saved.' },
  failed: { label: 'Clip request failed', description: 'The attempt ended with a failure.' },
  captured: { label: 'Clip response captured', description: 'Register the saved response before recalculating scores.' },
  ready_to_rescore: { label: 'Clip registered; ready for rescore', description: 'Explicit recalculation evaluates the saved evidence and may still be inconclusive.' },
}

/** Shows the first-page status of opt-in Azure clip attempts, without replaying audio or changing scores. */
export function RecoveryProgress({ progress, readingIndex }: { progress?: RecoveryProgressEntry[]; readingIndex?: number }) {
  const selected = (progress ?? []).filter(attempt => readingIndex === undefined || attempt.reading_number === readingIndex)
  if (selected.length === 0) return null

  return <section className="admin-checklist-evidence admin-recovery-progress" aria-label="Azure clip attempt progress">
    <h3>Azure clip attempt progress</h3>
    <ul className="admin-evidence-findings">
      {selected.map(attempt => {
        const status = recoveryProgressMessages[attempt.state]
        const statusTone = attempt.state === 'failed' || attempt.state === 'interrupted' ? 'admin-evidence-error' : 'admin-evidence-unresolved'
        return <li className={`admin-evidence-finding ${statusTone}`} key={`${attempt.reading_result_id}:${attempt.request_key}`}>
          <strong>Reading {attempt.reading_number}</strong>
          <span className={`admin-evidence-status ${statusTone}`}>{status.label}</span>
          <p>{status.description}</p>
          {attempt.targets.length > 0 ? <ul className="admin-recovery-progress-targets">
            {attempt.targets.map(target => <li key={`${target.item_id}:${target.target_occurrence_id}`}>
              <strong>{target.source_text || 'Target word unavailable'}</strong>
              <small>Item {target.item_id}</small>
              <small>{recoveryBlockerLabel(target.original_blocker)}</small>
            </li>)}
          </ul> : <p>No target details are available for this attempt.</p>}
        </li>
      })}
    </ul>
  </section>
}

function recoveryBlockerLabel(blocker: string): string {
  switch (blocker) {
    case 'target_word_alignment_ambiguous':
    case 'target_word_alignment_unassessable':
      return 'The saved reading could not reliably align this word.'
    case 'provider_word_missing':
    case 'provider_phonemes_missing':
    case 'provider_phone_symbol_missing':
    case 'provider_phone_score_missing':
    case 'provider_phone_scores_missing':
    case 'word_error_type_missing':
      return 'The saved reading did not contain enough pronunciation detail for this check.'
    case 'target_is_unique_lowest_scoring_phone':
      return 'The original assessment flagged this sound as an error. A short-clip recheck may confirm or revise it.'
    case 'lowest_phone_score_is_tied':
      return 'Several sounds received the same lowest score, so the rule could not identify which one was mispronounced.'
    case 'target_word_observation_missing':
      return 'The saved reading did not contain an observation for this word.'
    case 'stored_alignment_does_not_match_provider_evidence':
      return 'The saved word alignment did not agree with provider evidence.'
    default:
      return 'The original result had an unresolved evidence gap.'
  }
}

/** Shows saved replay decisions for Azure clip evidence in the selected reading scope. */
export function RecoveryDecisions({ decisions, readingIndex, summaries, assessmentId, session, updateSession }: {
  decisions?: RecoveryReplayDecision[]
  readingIndex?: number
  summaries?: Summary[]
  assessmentId?: string
  session?: CenterSession
  updateSession?: (session: CenterSession | null) => void
}) {
  const selected = (decisions ?? []).filter(decision => readingIndex === undefined || decision.reading_number === readingIndex)
  const [preview, setPreview] = useState<{ decisionId: string; loading: boolean; url?: string; error?: string } | null>(null)
  const activePreview = useRef<{ controller: AbortController; url?: string } | null>(null)

  useEffect(() => () => {
    const active = activePreview.current
    activePreview.current = null
    active?.controller.abort()
    if (active?.url) URL.revokeObjectURL(active.url)
  }, [])

  if (selected.length === 0) return null

  function clearPreview() {
    const active = activePreview.current
    activePreview.current = null
    active?.controller.abort()
    if (active?.url) URL.revokeObjectURL(active.url)
  }

  function toggleAudio(decision: RecoveryReplayDecision) {
    if (!assessmentId || !session || !updateSession || !canLoadRecoveryAudio(decision)) return
    const decisionId = recoveryDecisionId(decision)
    if (preview?.decisionId === decisionId && !preview.loading && preview.url) {
      clearPreview()
      setPreview(null)
      return
    }

    clearPreview()
    const controller = new AbortController()
    activePreview.current = { controller }
    setPreview({ decisionId, loading: true })
    void getRecoveryAudio(assessmentId, decision.request_key, session, updateSession, controller.signal)
      .then(blob => {
        if (controller.signal.aborted || activePreview.current?.controller !== controller) return
        const url = URL.createObjectURL(blob)
        activePreview.current.url = url
        setPreview({ decisionId, loading: false, url })
      })
      .catch(cause => {
        if (controller.signal.aborted || activePreview.current?.controller !== controller) return
        setPreview({
          decisionId,
          loading: false,
          error: cause instanceof Error ? cause.message : 'Saved recovery audio could not be loaded.',
        })
      })
  }

  return <section className="admin-checklist-evidence" aria-label="Azure clip recovery decisions">
    <h3>Azure clip recovery decisions</h3>
    <ul className="admin-evidence-findings">
      {selected.map(decision => <li className={`admin-evidence-finding${decision.state === 'review_conflict' && !hasAcceptedErrorRecheck(decision, selected) ? ' admin-evidence-unresolved' : ''}`} key={recoveryDecisionId(decision)}>
        <strong>Reading {decision.reading_number}</strong>
        {decision.item_id != null ? <small>Checklist item {decision.item_id}</small> : null}
        {decision.target_occurrence_id ? <small>{decision.state === 'review_conflict' ? 'Target occurrence' : 'Target'} {decision.target_occurrence_id}</small> : null}
        <span className={`admin-evidence-status ${hasAcceptedErrorRecheck(decision, selected) ? 'admin-evidence-not-applicable' : recoveryStatusClass(decision.state)}`}>{hasAcceptedErrorRecheck(decision, selected) ? 'Recheck comparison' : recoveryStatusLabel(decision.state)}</span>
        {decision.artifact_sha256 ? <p><strong>Evidence source:</strong> Azure clip</p> : null}
        <p>{recoveryReason(decision.reason)}</p>
        {decision.state === 'review_conflict' ? <RecoveryConflictNote decision={decision} summaries={summaries} acceptedRecheck={hasAcceptedErrorRecheck(decision, selected)} /> : null}
        {decision.original_blocker ? <small>Original blocker: {recoveryReason(decision.original_blocker)}</small> : null}
        {decision.artifact_sha256 ? <small>Artifact SHA-256: {decision.artifact_sha256}</small> : null}
        {decision.audio_timing ? <RecoveryAudioTimingDetails timing={decision.audio_timing} /> : null}
        {canLoadRecoveryAudio(decision) && assessmentId && session && updateSession ? <div className="admin-recovery-audio">
          <button className="admin-outline-button" type="button" disabled={preview?.decisionId === recoveryDecisionId(decision) && preview.loading}
            onClick={() => toggleAudio(decision)}>
            {preview?.decisionId === recoveryDecisionId(decision)
              ? preview.loading ? 'Loading audio…' : preview.url ? 'Hide audio' : 'Retry audio'
              : 'Load audio'}
          </button>
          {preview?.decisionId === recoveryDecisionId(decision) && preview.url
            ? <RecoveryAudioPlayer url={preview.url} timing={decision.audio_timing} readingNumber={decision.reading_number} />
            : null}
          {preview?.decisionId === recoveryDecisionId(decision) && preview.error
            ? <p className="admin-form-error" role="alert">{preview.error}</p>
            : null}
        </div> : null}
      </li>)}
    </ul>
  </section>
}

function recoveryDecisionId(decision: RecoveryReplayDecision): string {
  return [
    decision.reading_result_id, decision.request_key, decision.item_id, decision.target_occurrence_id,
    decision.state, decision.artifact_sha256,
  ].join(':')
}

function canLoadRecoveryAudio(decision: RecoveryReplayDecision): decision is RecoveryReplayDecision & {
  request_key: string
  artifact_sha256: string
} {
  return (decision.state === 'recovered' || decision.state === 'inconclusive' || decision.state === 'review_conflict')
    && Boolean(decision.request_key && decision.artifact_sha256)
}

function RecoveryAudioTimingDetails({ timing }: { timing: RecoveryAudioTiming }) {
  const clipWindow = formatAudioWindow(timing.clip_window_100ns)
  const readingWindow = formatAudioWindow(timing.reading_window_100ns)
  const sourceWindow = formatAudioWindow(timing.source_window_100ns)
  return <div className="admin-recovery-audio-timing" aria-label="Recovery word timing">
    <small>Reference word ID: {timing.reference_word_id}</small>
    {clipWindow ? <small>Clip word position: {clipWindow}</small> : null}
    {readingWindow ? <small>Reading word position: {readingWindow}</small> : null}
    {sourceWindow ? <small>Source word position: {sourceWindow}</small> : null}
  </div>
}

function formatAudioWindow(window: number[] | null | undefined): string | null {
  if (!window || window.length !== 2 || !window.every(value => Number.isFinite(value) && value >= 0) || window[1]! < window[0]!) return null
  const startSeconds = window[0]! / 10_000_000
  const endSeconds = window[1]! / 10_000_000
  return `${startSeconds.toFixed(2)}–${endSeconds.toFixed(2)} s`
}

function RecoveryAudioPlayer({ url, timing, readingNumber }: {
  url: string
  timing?: RecoveryAudioTiming | null
  readingNumber: number
}) {
  const audio = useRef<HTMLAudioElement>(null)
  const [metadataLoaded, setMetadataLoaded] = useState(false)
  const clipStart = timing?.clip_window_100ns?.[0]
  const seekable = typeof clipStart === 'number' && Number.isFinite(clipStart) && clipStart >= 0

  return <div className="admin-recovery-audio-player">
    <audio ref={audio} controls preload="metadata" src={url} aria-label={`Saved recovery audio for reading ${readingNumber}`}
      onLoadedMetadata={() => setMetadataLoaded(true)} />
    {seekable ? <button className="admin-outline-button" type="button" disabled={!metadataLoaded}
      onClick={() => {
        const element = audio.current
        if (!element || typeof clipStart !== 'number') return
        element.currentTime = element.duration > 0 ? Math.min(clipStart / 10_000_000, element.duration) : clipStart / 10_000_000
      }}>Seek to word start</button> : null}
  </div>
}

function hasAcceptedErrorRecheck(decision: RecoveryReplayDecision, decisions: RecoveryReplayDecision[]): boolean {
  if (decision.state !== 'review_conflict' || decision.conflict?.original_outcome !== 'ERROR'
    || decision.conflict.clip_outcome !== 'CORRECT' || !decision.request_key || !decision.artifact_sha256
    || decision.item_id == null || !decision.target_occurrence_id) return false
  return decisions.some(candidate => candidate.state === 'recovered'
    && candidate.reading_number === decision.reading_number && candidate.reading_result_id === decision.reading_result_id
    && candidate.request_key === decision.request_key && candidate.artifact_sha256 === decision.artifact_sha256
    && candidate.item_id === decision.item_id && candidate.target_occurrence_id === decision.target_occurrence_id)
}

function RecoveryConflictNote({ decision, summaries, acceptedRecheck = false }: { decision: RecoveryReplayDecision; summaries?: Summary[]; acceptedRecheck?: boolean }) {
  const target = summaries
    ?.find(summary => summary.reading_index === decision.reading_number && summary.item_id === decision.item_id)
    ?.target_details?.find(detail => detail.target_occurrence_id === decision.target_occurrence_id)
  return <div role="note" aria-label="Saved result and recovery clip">
    {target?.example ? <strong>{target.example}</strong> : null}
    {target?.location ? <small>{target.location}</small> : null}
    {decision.conflict ? <>
      <p><strong>Saved result</strong> {recoveryOutcomeLabel(decision.conflict.original_outcome)}</p>
      <p><strong>Azure clip result</strong> {recoveryOutcomeLabel(decision.conflict.clip_outcome)}</p>
    </> : null}
    <p>{acceptedRecheck
      ? 'Scoring uses the accepted short-clip recheck for this target. The original error remains in engine evidence.'
      : 'Scoring uses the saved result for this target.'}</p>
  </div>
}

function recoveryReason(reason: string): string {
  switch (reason) {
    case ambiguousWordAlignment: return 'The saved reading could not reliably match this word to the reference.'
    case 'lowest_phone_score_is_tied': return recoveryBlockerLabel(reason)
    case 'missing_finding': return 'The saved reading has no detector finding for this target.'
    case 'positive_recovery_lacks_independent_target_support':
      return 'The clip matched the word, but its phoneme measurements could not confirm the expected sound.'
    case 'saved_capture_failed_provenance_or_measurement_validation':
      return 'The saved clip failed the source, timing, or measurement checks.'
    case 'recovery_clip_context_edges_unmatched':
      return 'Azure could not match both ends of the reference phrase. The clip could not confirm this occurrence.'
    case 'registered_clip_audio_unverified':
      return 'The clip audio had not been verified against the original recording when this report was scored.'
    case 'secondary_clip_disagrees_with_saved_result':
      return 'The saved result and the Azure clip disagree.'
    case 'secondary_clip_conflict_review_unavailable':
      return 'The clip comparison could not be completed.'
    default: return reason.replace(/_/g, ' ')
  }
}

function recoveryOutcomeLabel(outcome: NonNullable<RecoveryReplayDecision['conflict']>['original_outcome']): string {
  return outcome === 'CORRECT' ? 'Correct' : 'Error'
}

function recoveryStatusLabel(state: RecoveryReplayDecision['state']): string {
  switch (state) {
    case 'recovered': return 'Recovered'
    case 'inconclusive': return 'Inconclusive'
    case 'previously_resolved': return 'Previously resolved'
    case 'ineligible': return 'Ineligible'
    case 'rejected': return 'Rejected'
    case 'duplicate': return 'Duplicate'
    case 'review_conflict': return 'Needs review'
  }
}

function recoveryStatusClass(state: RecoveryReplayDecision['state']): string {
  switch (state) {
    case 'recovered':
    case 'previously_resolved': return 'admin-evidence-not-applicable'
    case 'inconclusive':
    case 'review_conflict': return 'admin-evidence-unresolved'
    case 'rejected': return 'admin-evidence-error'
    case 'ineligible':
    case 'duplicate': return 'admin-evidence-not-applicable'
  }
}

/** Shows complete checklist snapshots or the legacy persisted-evidence projection. */
export function ResultEvidenceSummary({ items, summaries, errors = [], uncertainties = [], hasMoreFindings = false, readingIndex, requiredReadingIndices, pairedChecklistPresent = false,
  loading = false, error = '', available = true }: {
  items?: NonPerfectItem[]; summaries: Summary[]; errors?: ErrorDetail[]; uncertainties?: UncertaintyDetail[]
  hasMoreFindings?: boolean; readingIndex?: number; requiredReadingIndices?: number[]; pairedChecklistPresent?: boolean; loading?: boolean; error?: string; available?: boolean
}) {
  const hasStructuredSnapshots = summaries.some(summary => summary.checklist_examples != null || summary.whole_reading_score != null)
  const findings = combineDetectorFindings(errors, uncertainties)
  if (!items && summaries.length === 0 && findings.length === 0 && loading) {
    return <section className="admin-checklist-evidence" aria-label="Checklist coverage and detector findings">
      <h3>Checklist coverage by reading</h3><p role="status">Loading result details…</p>
    </section>
  }
  if (!items && summaries.length === 0 && findings.length === 0 && error) {
    return <section className="admin-checklist-evidence" aria-label="Checklist coverage and detector findings">
      <h3>Checklist coverage by reading</h3><p>No result details are available yet. Use Reload details to try again.</p>
    </section>
  }
  if (hasStructuredSnapshots) {
    return <ChecklistEvidenceMatrix items={items} summaries={summaries} findings={findings} readingIndex={readingIndex}
      requiredReadingIndices={requiredReadingIndices} hasMoreFindings={hasMoreFindings} pairedChecklistPresent={pairedChecklistPresent}
      loading={loading} error={error} available={available} />
  }
  return <LegacyEvidenceSummary items={items} summaries={summaries} findings={findings} hasMoreFindings={hasMoreFindings}
    readingIndex={readingIndex} loading={loading} error={error} available={available} />
}

/** Counts all selected readings, independently of how many detail pages are loaded. */
function LegacyEvidenceSummary({ items, summaries, findings, hasMoreFindings = false, readingIndex, loading, error, available }: {
  items?: NonPerfectItem[]; summaries: Summary[]; findings: DetectorFinding[]; hasMoreFindings?: boolean; readingIndex?: number
  loading: boolean; error: string; available: boolean
}) {
  const grouped = new Map<number, Summary>()
  for (const summary of summaries) {
    if (readingIndex !== undefined && summary.reading_index !== readingIndex) continue
    const current = grouped.get(summary.item_id)
    grouped.set(summary.item_id, current ? {
      ...current,
      details_available: current.details_available && summary.details_available,
      expected_examples: current.expected_examples + summary.expected_examples,
      correct_examples: current.correct_examples + summary.correct_examples,
      error_examples: current.error_examples + summary.error_examples,
      uncertain_examples: current.uncertain_examples + summary.uncertain_examples,
      applicable_examples: sumOptional(current.applicable_examples, summary.applicable_examples),
      not_applicable_examples: sumOptional(current.not_applicable_examples, summary.not_applicable_examples),
      unresolved_examples: sumOptional(current.unresolved_examples, summary.unresolved_examples),
      checklist_examples: current.checklist_examples || summary.checklist_examples
        ? [...(current.checklist_examples ?? []), ...(summary.checklist_examples ?? [])]
        : undefined,
      target_details: current.target_details || summary.target_details
        ? [...(current.target_details ?? []), ...(summary.target_details ?? [])]
        : undefined,
      whole_reading_score: current.whole_reading_score ?? summary.whole_reading_score,
      coverage: summaryCoverage(current, summary),
      uncertainty_affects_band: current.uncertainty_affects_band || summary.uncertainty_affects_band,
    } : { ...summary })
  }
  // The saved list includes checks without percentage summaries (e.g. incidence
  // checks), and must not disappear when the selected reading has no findings.
  type LegacyItem = { item_id: number; item_label: string; band?: string | null; assessment_basis?: NonPerfectItem['assessment_basis']; item_status?: Summary['item_status']; unscored_reason?: Summary['unscored_reason'] }
  const trackedById = new Map<number, LegacyItem>()
  for (const item of items ?? []) {
    if (item.band && item.band !== 'Perfect') trackedById.set(item.item_id, item)
  }
  for (const summary of grouped.values()) {
    if ((summary.band && summary.band !== 'Perfect')
      || (summary.item_status === 'UNSCORED' && summary.unscored_reason === 'EVIDENCE_INCOMPLETE')) {
      if (!trackedById.has(summary.item_id)) trackedById.set(summary.item_id, summary)
    }
  }
  for (const finding of findings) {
    if (readingIndex !== undefined && finding.reading_index !== readingIndex) continue
    if (!trackedById.has(finding.item_id)) trackedById.set(finding.item_id, {
      item_id: finding.item_id, item_label: finding.item_label, band: null,
      ...(finding.assessment_basis ? { assessment_basis: finding.assessment_basis } : {}),
    })
  }
  const tracked = [...trackedById.values()].sort((a, b) => a.item_id - b.item_id)
  const provisionalSentenceStressNote = 'This provisional detector has not been validated against expert judgments.'
  const heading = 'Results and findings'
  return <section className="admin-evidence-summary" aria-label={heading}>
    <h3>{heading}{items ? ` (${tracked.length})` : ''}</h3>
    <p>Saved bands cover all readings. For percentage checks, uncertain examples remain in the denominator and are not confirmed pronunciation errors.</p>
    {!items ? <p className="admin-result-details-notice">Only checks with available example summaries are listed by this older server; the list may be incomplete.</p> : null}
    {!tracked.length ? <p>{items ? 'No scored items below Perfect or findings.' : 'No results or findings in the available summaries.'}</p> : null}
    <div className="admin-table-scroll"><table className="admin-table admin-evidence-summary-table">
      <caption className="visually-hidden">Coverage for {readingIndex === undefined ? 'all readings' : `Reading ${readingIndex}`}; saved bands are unchanged</caption>
      <thead><tr><th scope="col">Check</th><th scope="col">Saved band (all readings)</th><th scope="col">Counted as correct</th><th scope="col">Error examples</th><th scope="col">Uncertain examples</th><th scope="col">Error words / positions</th><th scope="col">Explanation</th></tr></thead>
      <tbody>{tracked.map(item => {
        const row = grouped.get(item.item_id)
        const incomplete = 'item_status' in item && item.item_status === 'UNSCORED' && item.unscored_reason === 'EVIDENCE_INCOMPLETE'
        const provisionalSentenceStress = 'assessment_basis' in item && item.assessment_basis === 'PROVISIONAL_SENTENCE_STRESS'
        const itemFindings = findings.filter(finding => finding.item_id === item.item_id
          && (readingIndex === undefined || finding.reading_index === readingIndex))
        const checklistOutcomes = (row?.checklist_examples ?? []).filter(example => example.status === 'ERROR' || example.status === 'UNRESOLVED')
        const explanation = incomplete && row ? `Only ${row.correct_examples + row.error_examples} of ${row.applicable_examples ?? row.expected_examples} applicable checklist examples were resolved; ${row.unresolved_examples ?? row.uncertain_examples} remain unresolved. No item band was assigned.`
          : !row ? 'No percentage-example summary is available for this check. Review the findings below.'
          : !row.details_available ? 'Some selected readings lack detailed evidence; counts cannot explain the saved band reliably.'
          : row.uncertainty_affects_band ? row.error_examples === 0
            ? provisionalSentenceStress
              ? 'No stored error examples, but some examples could not be confirmed. This reduces the percentage.'
              : 'No confirmed pronunciation errors, but some examples could not be confirmed. This reduces the percentage.'
            : provisionalSentenceStress
              ? 'Stored error examples and uncertain examples reduce the percentage.'
              : 'Both error examples and uncertain examples reduce the percentage.'
          : row.error_examples > 0 ? provisionalSentenceStress
            ? 'Stored error examples were recorded in the selected readings.'
            : 'Confirmed pronunciation errors were detected in the selected readings.'
          : row.uncertain_examples > 0 ? 'Stored evidence contains uncertainty. The saved band has not been recalculated.'
          : 'All selected examples were counted as correct. The saved all-readings band has not been recalculated.'
        return <tr key={item.item_id}>
          <td><strong>{item.item_id}. {item.item_label}</strong>{provisionalSentenceStress ? <small>Provisional sentence-stress result</small> : null}</td>
          <td>{item.band ?? (incomplete ? 'Insufficient evidence' : 'Unscored')}</td>
          <td>{row?.details_available ? `${row.correct_examples + (row.checklist_examples != null ? row.error_examples : 0)} / ${row.applicable_examples ?? row.expected_examples}` : 'Coverage unavailable'}</td>
          <td>{row?.details_available ? row.error_examples : '—'}</td><td>{row?.details_available ? row.unresolved_examples ?? row.uncertain_examples : '—'}</td>
          <td>{checklistOutcomes.length ? <ul>{checklistOutcomes.map((example, index) => <li key={`${example.reading_number}:${example.example_id}:${index}`}>
            <strong>{example.source_text || example.example_id}</strong>
            <small>Reading {example.reading_number}{example.human_line_number === null ? '' : ` · workbook line ${example.human_line_number}`} · {example.status === 'ERROR' ? 'Error' : 'Unresolved'}</small>
            {example.reason ? <small>{example.reason.replace(/[_-]+/g, ' ')}</small> : null}
            {example.target_occurrence_ids.length ? <details className="admin-checklist-targets">
              <summary>Evidence targets ({example.target_occurrence_ids.length})</summary>
              <ul>{example.target_occurrence_ids.map((targetId, targetIndex) => <li key={`${targetId}:${targetIndex}`}>{targetId}</li>)}</ul>
            </details> : null}
          </li>)}</ul> : itemFindings.length ? <ul className="admin-evidence-findings">{itemFindings.map(finding => <li key={`${rowKey(finding)}:${finding.outcome}`}>
            <DetectorFindingEvidence finding={finding} />
          </li>)}</ul> : row?.details_available && row.error_examples === 0
            ? provisionalSentenceStress ? 'No stored error examples in selected readings.' : 'No confirmed error examples in selected readings.'
            : loading && !available ? 'Loading result details…' : error ? 'Findings could not be loaded.' : 'No error locations loaded.'}
            {hasMoreFindings ? <small>Locations reflect loaded findings only. Load more findings to see remaining occurrences.</small> : null}</td>
          <td>{explanation}{provisionalSentenceStress ? <small>{provisionalSentenceStressNote}</small> : null}</td>
        </tr>
      })}</tbody>
    </table></div>
    {hasMoreFindings ? <p className="admin-result-details-notice">Detector findings above include loaded pages only. Load more findings to see remaining occurrences.</p> : null}
    {!items && summaries.length === 0 && findings.length === 0
      ? <p className="admin-result-details-notice">{available ? 'Only checks with available example summaries are listed by this older server; the list may be incomplete.' : 'Detailed results are unavailable for this historical result.'}</p>
      : null}
  </section>
}

function ChecklistEvidenceMatrix({ items, summaries, findings, readingIndex, requiredReadingIndices, hasMoreFindings, pairedChecklistPresent, loading, error, available }: {
  items?: NonPerfectItem[]
  summaries: Summary[]
  findings: DetectorFinding[]
  readingIndex?: number
  requiredReadingIndices?: number[]
  hasMoreFindings: boolean
  pairedChecklistPresent: boolean
  loading: boolean
  error: string
  available: boolean
}) {
  const [showPerfect, setShowPerfect] = useState(false)
  const indices = readingIndex === undefined
    ? [...new Set([...(requiredReadingIndices ?? []), ...summaries.map(summary => summary.reading_index), ...findings.map(finding => finding.reading_index)])].sort((a, b) => a - b)
    : [readingIndex]
  const summariesByItem = new Map<number, Map<number, Summary>>()
  for (const summary of summaries) {
    const byReading = summariesByItem.get(summary.item_id) ?? new Map<number, Summary>()
    byReading.set(summary.reading_index, summary)
    summariesByItem.set(summary.item_id, byReading)
  }
  const labels = new Map<number, string>()
  for (const summary of summaries) labels.set(summary.item_id, summary.item_label)
  for (const item of items ?? []) if (!labels.has(item.item_id)) labels.set(item.item_id, item.item_label)
  for (const finding of findings) if (!labels.has(finding.item_id)) labels.set(finding.item_id, finding.item_label)
  const savedBands = new Map((items ?? []).map(item => [item.item_id, item.band]))
  const ids = [...labels.keys()].sort((left, right) => left - right)
  const perfectIds = ids.filter(itemId => {
    const itemSummaries = [...(summariesByItem.get(itemId)?.values() ?? [])]
    return (savedBands.get(itemId) ?? itemSummaries.find(summary => summary.band)?.band) === 'Perfect'
      && !itemSummaries.some(summary => summary.item_status === 'UNSCORED')
  })
  const findingItemIds = new Set(findings.map(finding => finding.item_id))
  const hiddenPerfectIds = perfectIds.filter(itemId => !findingItemIds.has(itemId))

  return <section className="admin-checklist-evidence" aria-label="Checklist coverage and saved bands">
    <div className="admin-checklist-heading">
      <h3>Checklist coverage by reading</h3>
      {hiddenPerfectIds.length ? <button className="admin-outline-button" type="button" aria-pressed={showPerfect}
        onClick={() => setShowPerfect(value => !value)}>{showPerfect ? 'Hide Perfect checks' : `Show Perfect checks (${hiddenPerfectIds.length})`}</button> : null}
    </div>
    <details className="admin-checklist-scoring-help">
      <summary>How bands are calculated</summary>
      <p>{pairedChecklistPresent
        ? 'The Combined assessment section shows each stable checklist example once across the recordings. Recording-level counts below are calibration details. Perfect requires 100% correct applicable examples, Good at least 80%, and Needs Improvement at least 50%; unresolved combined examples withhold a band. Whole-reading checks keep their own scoring rule.'
        : 'For standard checks, correct examples are divided by applicable examples across all required readings. Perfect requires 100%, Good at least 80%, and Needs Improvement at least 50%. An unresolved example withholds the band. Whole-reading checks use the calculation shown for that item.'}</p>
    </details>
    <div className="admin-evidence-legend" aria-label="Outcome colors">
      <span className="admin-evidence-status admin-evidence-correct">Correct</span>
      <span className="admin-evidence-status admin-evidence-error">Error</span>
      <span className="admin-evidence-status admin-evidence-unresolved">Unresolved</span>
      <span className="admin-evidence-status admin-evidence-not-applicable">Not applicable</span>
    </div>
    {readingIndex !== undefined ? <p className="admin-result-details-notice">Reading {readingIndex} is selected. Its coverage is shown below, but the pooled checklist calculation is unavailable in this filtered view. The saved band still covers all readings.</p> : null}
    <div className="admin-table-scroll admin-checklist-matrix-scroll" role="region" aria-label="Checklist evidence by reading" tabIndex={0}>
      <table className="admin-table admin-checklist-matrix">
        <caption className="visually-hidden">Checklist coverage per reading and pooled explanation for the saved all-readings band</caption>
        <thead><tr><th scope="col">Check</th><th scope="col">Saved band (all readings)</th>
          {indices.map(index => <th scope="col" key={index}>Reading {index}</th>)}
          <th scope="col">{pairedChecklistPresent ? 'Per-recording score detail' : 'All-readings calculation'}</th></tr></thead>
        <tbody>{ids.map(itemId => {
          const itemSummaries = summariesByItem.get(itemId) ?? new Map<number, Summary>()
          const summaryList = [...itemSummaries.values()]
          const savedBand = savedBands.get(itemId) ?? summaryList.find(summary => summary.band)?.band ?? null
          const itemStatus = summaryList.find(summary => summary.item_status === 'UNSCORED')
          const isSpecial = itemId === 47 || itemId === 48 || itemId === 55
          const savedBandText = savedBand ?? (itemStatus?.unscored_reason === 'EVIDENCE_INCOMPLETE' ? 'Insufficient evidence' : 'No saved band')
          const savedBandModifier = savedBand === 'Perfect' || savedBand === 'Good' ? 'correct'
            : savedBand === 'Needs Improvement' || savedBand === 'Unclear' ? 'error' : 'unresolved'
          return <tr key={itemId} hidden={!showPerfect && hiddenPerfectIds.includes(itemId)}>
            <th scope="row"><strong>{itemId}. {labels.get(itemId)}</strong></th>
            <td><span className={`admin-evidence-status admin-evidence-${savedBandModifier}`}>{savedBandText}</span></td>
            {indices.map(index => <td key={index}><ChecklistReadingEvidence summary={itemSummaries.get(index)} readingIndex={index}
              findings={findings.filter(finding => finding.reading_index === index && finding.item_id === itemId)}
              loading={loading} error={error} available={available} /></td>)}
            <td><PooledScoreExplanation itemId={itemId} isSpecial={isSpecial} summaries={summaryList}
              requiredReadingIndices={requiredReadingIndices ?? indices} readingIndex={readingIndex} savedBand={savedBand}
              pairedChecklistPresent={pairedChecklistPresent} /></td>
          </tr>
        })}</tbody>
      </table>
    </div>
    {ids.length > 0 && ids.length === hiddenPerfectIds.length && !showPerfect ? <p>All available saved bands are Perfect.</p> : null}
    {!ids.length ? <p>No checklist or special-score summaries are available for this result.</p> : null}
    {hasMoreFindings ? <p className="admin-result-details-notice">Detector findings shown in this matrix include loaded pages only. Load more findings to see remaining occurrences.</p> : null}
    {error ? <p className="admin-result-details-notice" role="status">Some detector findings could not be loaded. The matrix shows findings from pages already loaded.</p> : null}
  </section>
}

function ChecklistReadingEvidence({ summary, readingIndex, findings, loading, error, available }: {
  summary?: Summary; readingIndex: number; findings: DetectorFinding[]; loading: boolean; error: string; available: boolean
}) {
  if (!summary) return <div>
    <p className="admin-checklist-unavailable">No saved checklist snapshot for Reading {readingIndex}.</p>
    <UnmatchedDetectorFindings findings={findings} loading={loading} error={error} available={available} />
  </div>
  if (!summary.details_available) return <div>
    <p className="admin-checklist-unavailable">Detailed evidence is unavailable for Reading {readingIndex}.</p>
    <UnmatchedDetectorFindings findings={findings} loading={loading} error={error} available={available} />
  </div>

  const applicable = summary.applicable_examples
  const resolved = summary.correct_examples + summary.error_examples
  const evidenceCoverage = applicable == null || applicable === 0 ? null : resolved / applicable
  const unresolved = unresolvedCount(summary)
  const notApplicable = summary.not_applicable_examples ?? 0
  const examples = summary.checklist_examples ?? []
  const targetAssignments = assignFindingsToChecklistTargets(summary, findings)

  return <div className="admin-checklist-reading-evidence">
    <p><strong>{applicable == null ? 'Applicable count unavailable' : `${resolved} of ${applicable} applicable resolved`}</strong>
      <small>{applicable === 0 ? 'No applicable examples' : evidenceCoverage == null ? 'Coverage percentage unavailable' : ` · Evidence coverage ${formatPercent(evidenceCoverage)}`}</small></p>
    <p>Correct {summary.correct_examples} · Error {summary.error_examples} · Unresolved {unresolved} · Not applicable {notApplicable}</p>
      {summary.checklist_examples == null
      ? <><p className="admin-checklist-unavailable">Named checklist examples are unavailable from this server.</p>
        <UnmatchedDetectorFindings findings={findings} loading={loading} error={error} available={available} /></>
      : <details className="admin-checklist-examples-disclosure">
        <summary>Examples ({examples.length})</summary>
        {examples.length ? <ul className="admin-checklist-examples">
          {examples.map((example, index) => <ChecklistExampleEvidence key={`${example.reading_number}:${example.example_id}:${index}`}
            example={example} targetDetails={summary.target_details ?? []} attachedFindings={targetAssignments.attachedByExample.get(index) ?? []} />)}
        </ul> : <p>No named examples were stored for this reading.</p>}
      </details>}
    {summary.checklist_examples != null ? <UnmatchedDetectorFindings findings={targetAssignments.unmatched} loading={loading} error={error} available={available} /> : null}
  </div>
}

function ChecklistExampleEvidence({ example, targetDetails, attachedFindings }: {
  example: ChecklistExample; targetDetails: ChecklistTargetDetail[]; attachedFindings: DetectorFinding[]
}) {
  const line = example.human_line_number == null ? 'workbook line not recorded' : `workbook line ${example.human_line_number}`
  const scope = checklistScopeLabel(example.scope)
  const alignmentBlocked = example.reason === ambiguousWordAlignment
  const hasAlignmentExplanation = alignmentBlocked && targetDetails.some(target =>
    target.alignment_explanation && example.target_occurrence_ids.includes(target.target_occurrence_id))

  return <li className="admin-checklist-example">
    <strong>{example.source_text || 'Checklist text not recorded'}</strong>
    <small>Example {example.example_id} · Reading {example.reading_number} · {line} · {scope} · <ChecklistStatusBadge status={example.status} /></small>
    {alignmentBlocked && !hasAlignmentExplanation
      ? <small>The app could not link this passage word to a specific word in Azure’s transcript. The sound remains unassessed.</small>
      : !alignmentBlocked && example.reason ? <small>Reason {example.reason.replace(/[_-]+/g, ' ')}</small> : null}
    <ChecklistTargets targetIds={example.target_occurrence_ids} targetDetails={targetDetails} findings={attachedFindings} />
  </li>
}

function ChecklistTargets({ targetIds, targetDetails, findings }: { targetIds: string[]; targetDetails: ChecklistTargetDetail[]; findings: DetectorFinding[] }) {
  const detailsById = new Map(targetDetails.map(detail => [detail.target_occurrence_id, detail]))
  const uniqueTargetIds = [...new Set(targetIds)]
  if (!uniqueTargetIds.length) return <small className="admin-checklist-targets-empty">No evidence targets were recorded for this example.</small>
  if (uniqueTargetIds.length === 1) return <div className="admin-checklist-targets"><strong>Target evidence</strong>
    <ChecklistTargetEvidence targetId={uniqueTargetIds[0]!} target={detailsById.get(uniqueTargetIds[0]!)}
      findings={findings.filter(finding => finding.target_occurrence_id === uniqueTargetIds[0])} /></div>
  return <details className="admin-checklist-targets">
    <summary>Target evidence ({uniqueTargetIds.length})</summary>
    <ul>{uniqueTargetIds.map((targetId, index) => <li key={`${targetId}:${index}`}>
      <ChecklistTargetEvidence targetId={targetId} target={detailsById.get(targetId)}
        findings={findings.filter(finding => finding.target_occurrence_id === targetId)} />
    </li>)}</ul>
  </details>
}

function ChecklistTargetEvidence({ targetId, target, findings }: { targetId: string; target?: ChecklistTargetDetail; findings: DetectorFinding[] }) {
  const hasReadableDetails = Boolean(target?.example || target?.location || target?.context || target?.expected)
  return <div className="admin-checklist-target-evidence">
    {target?.example ? <strong>{target.example}</strong> : <span>Readable target label unavailable</span>}
    {target?.location ? <small>Position: {target.location}</small> : null}
    {target?.expected ? <small>Expected: {target.expected}</small> : null}
    {target?.context ? <small>Context: {target.context}</small> : null}
    {!hasReadableDetails ? <small>Readable target details are unavailable from this server.</small> : null}
    {target?.alignment_explanation ? <p>{target.alignment_explanation}</p> : null}
    {findings.map(finding => <DetectorFindingEvidence key={`${rowKey(finding)}:${finding.outcome}`} finding={finding} target={target} compact />)}
    {target?.azure_word_responses?.length ? <AzureTargetWordResponses responses={target.azure_word_responses} /> : null}
    <details className="admin-result-target-id"><summary>Technical target ID</summary><code>{targetId}</code></details>
  </div>
}

function AzureTargetWordResponses({ responses }: { responses: NonNullable<ChecklistTargetDetail['azure_word_responses']> }) {
  const [expanded, setExpanded] = useState(false)
  const hasPossibleMatches = responses.some(response => response.alignment_status !== 'MATCHED')
  const primaryResponse = responses.find(response => response.alignment_status !== 'MATCHED') ?? responses[0]
  const primaryPreview = primaryResponse ? azureWordResponsePreview(primaryResponse.response) : null
  const primaryLabel = primaryResponse?.alignment_status === 'MATCHED' ? 'Matched word' : null
  const additionalResponses = Math.max(0, responses.length - 1)
  return <details className="admin-azure-word-response" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Azure raw word response{hasPossibleMatches ? ' · Possible match' : ''}
      {primaryResponse ? <>{primaryLabel ? ` · ${primaryLabel}` : ''}{primaryPreview?.word ? ` “${primaryPreview.word}”` : ''}
        {primaryPreview?.readingWindow ? ` · ${primaryPreview.readingWindow} into the reading` : ''}
        {additionalResponses ? ` · +${additionalResponses} more` : ''}</> : null}</summary>
    {expanded ? responses.map(({ observed_word_index, alignment_status, response }) => {
      const preview = azureWordResponsePreview(response)
      return <div key={observed_word_index}>
        <small>Azure word index {observed_word_index} (zero-based) · {alignment_status === 'MATCHED' ? 'Matched word' : 'Possible match'}
          {preview.word ? ` · “${preview.word}”` : ''}{preview.readingWindow ? ` · ${preview.readingWindow} into the reading` : ''}</small>
        <pre>{JSON.stringify(response, null, 2)}</pre>
      </div>
    }) : null}
  </details>
}

function azureWordResponsePreview(response: unknown): { word: string | null; readingWindow: string | null } {
  if (response == null || typeof response !== 'object' || Array.isArray(response)) {
    return { word: null, readingWindow: null }
  }
  const raw = response as Record<string, unknown>
  const word = [raw.Word, raw.Label, raw.Grapheme].find((value): value is string =>
    typeof value === 'string' && value.trim().length > 0,
  )?.trim() ?? null
  const offset = raw.Offset
  const duration = raw.Duration
  const readingWindow = typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0
    && typeof duration === 'number' && Number.isSafeInteger(duration) && duration > 0
    && Number.isSafeInteger(offset + duration)
    ? formatAudioWindow([offset, offset + duration])
    : null
  return { word, readingWindow }
}

function assignFindingsToChecklistTargets(summary: Summary, findings: DetectorFinding[]): {
  attachedByExample: Map<number, DetectorFinding[]>
  unmatched: DetectorFinding[]
} {
  const firstExampleByTargetId = new Map<string, number>()
  for (const [exampleIndex, example] of (summary.checklist_examples ?? []).entries()) {
    if (example.reading_number !== summary.reading_index) continue
    for (const targetId of example.target_occurrence_ids) {
      if (!firstExampleByTargetId.has(targetId)) firstExampleByTargetId.set(targetId, exampleIndex)
    }
  }
  const attachedByExample = new Map<number, DetectorFinding[]>()
  const unmatched: DetectorFinding[] = []
  for (const finding of findings) {
    if (finding.reading_index !== summary.reading_index || finding.item_id !== summary.item_id) {
      unmatched.push(finding)
      continue
    }
    const exampleIndex = finding.supplementary ? undefined : firstExampleByTargetId.get(finding.target_occurrence_id)
    if (exampleIndex === undefined) {
      unmatched.push(finding)
      continue
    }
    const attached = attachedByExample.get(exampleIndex) ?? []
    attached.push(finding)
    attachedByExample.set(exampleIndex, attached)
  }
  return { attachedByExample, unmatched }
}

function ChecklistStatusBadge({ status }: { status: ChecklistExample['status'] }) {
  const modifier = status === 'CORRECT' ? 'correct'
    : status === 'ERROR' ? 'error'
    : status === 'UNRESOLVED' ? 'unresolved' : 'not-applicable'
  return <span className={`admin-evidence-status admin-evidence-${modifier}`}>{checklistStatusLabel(status)}</span>
}

function UnmatchedDetectorFindings({ findings, loading, error, available }: {
  findings: DetectorFinding[]; loading: boolean; error: string; available: boolean
}) {
  if (!findings.length) {
    if (loading && !available) return <p className="admin-checklist-unavailable" role="status">Loading detector findings…</p>
    if (error) return <p className="admin-checklist-unavailable">Findings could not be loaded.</p>
    return null
  }
  return <details className="admin-checklist-additional-findings" open>
    <summary>Additional detector findings ({findings.length})</summary>
    <ul className="admin-evidence-findings">{findings.map(finding => <li key={`${rowKey(finding)}:${finding.outcome}`}>
      <DetectorFindingEvidence finding={finding} />
    </li>)}</ul>
  </details>
}

function DetectorFindingEvidence({ finding, target, compact = false }: {
  finding: DetectorFinding; target?: ChecklistTargetDetail; compact?: boolean
}) {
  const isError = finding.outcome === 'ERROR'
  const modifier = isError ? 'error' : finding.outcome === 'UNSUPPORTED' ? 'not-applicable' : 'unresolved'
  const label = detectorFindingLabel(finding)
  const shownByTarget = compact && finding.reason_code === ambiguousWordAlignment && Boolean(target?.alignment_explanation)
  return <article className={`admin-evidence-finding admin-evidence-${modifier}`}>
    <span className={`admin-evidence-status admin-evidence-${modifier}`}>{label}</span>
    {!compact || !target?.example || target.example !== finding.example
      ? <strong>{finding.example || 'Word / span not localized'}</strong> : null}
    {!compact || !target?.location || target.location !== resultFindingLocation(finding)
      ? <small>Reading {finding.reading_index} · Position: {resultFindingLocation(finding)}</small> : null}
    {finding.context && (!compact || !target?.context || target.context !== finding.context)
      ? <small>Context: {finding.context}</small> : null}
    {!finding.scored_in_report ? <small>Check not scored in saved report</small> : null}
    {finding.supplementary ? <small>{finding.supplementary_label || 'Supplementary feedback · excluded from primary grade'}</small> : null}
    {finding.assessment_basis === 'PROVISIONAL_SENTENCE_STRESS'
      ? <small>Provisional sentence-stress detector; not validated against expert judgments.</small> : null}
    {!shownByTarget || finding.observed ? <small>{compact && target?.expected && target.expected === finding.expected ? '' : `Detector expected: ${finding.expected || 'Not recorded'} · `}Observed: {finding.observed || 'Not recorded'}</small> : null}
    {!shownByTarget ? <small title={finding.reason_code ?? undefined}>Reason: {finding.reason}</small> : null}
    {!compact ? <details className="admin-result-target-id"><summary>Technical target ID</summary><code>{finding.target_occurrence_id}</code></details> : null}
  </article>
}

function detectorFindingLabel(finding: DetectorFinding): string {
  if (finding.outcome === 'ERROR') return finding.assessment_basis === 'PROVISIONAL_SENTENCE_STRESS' ? 'Provisional error' : 'Confirmed error'
  if (finding.outcome === 'AMBIGUOUS' && ['linking_break_policy_uncalibrated', 'unexpected_linking_break_candidate_uncalibrated'].includes(finding.reason_code ?? '')) {
    return 'Uncertain · detection policy not validated'
  }
  if (finding.outcome === 'AMBIGUOUS' && ['pitch_and_duration_disagree', 'break_feedback_conflicting'].includes(finding.reason_code ?? '')) {
    return 'Uncertain · conflicting evidence'
  }
  if (finding.outcome === 'AMBIGUOUS') return 'Uncertain · not confirmed'
  if (finding.outcome === 'UNASSESSABLE') return 'Uncertain · insufficient evidence'
  return 'Not supported'
}

function combineDetectorFindings(errors: ErrorDetail[], uncertainties: UncertaintyDetail[]): DetectorFinding[] {
  const byKey = new Map<string, DetectorFinding>()
  for (const row of errors) byKey.set(rowKey(row), { ...row, outcome: 'ERROR' as const })
  for (const row of uncertainties) if (!byKey.has(rowKey(row))) byKey.set(rowKey(row), row)
  return [...byKey.values()]
}

/** Shows paired outcomes separately from the per-recording detector summary below. */
export function PairedChecklistSummary({ checklist, readingIndex }: {
  checklist?: PairedChecklist | null
  readingIndex?: number
}) {
  if (!checklist) return null
  const calibrations = checklist.recordings.filter(recording => readingIndex === undefined || recording.reading_number === readingIndex)
  return <section className="admin-paired-checklist" aria-label="Combined assessment and per-recording calibration">
    <div className="admin-checklist-heading">
      <div><h3>Combined assessment</h3><p>Each stable checklist example is counted once across the required recordings. The combined result stays the same when a reading filter is selected.</p></div>
    </div>
    {readingIndex !== undefined ? <p className="admin-result-details-notice">Reading {readingIndex} is selected. Combined outcomes still use every required recording; per-recording details below are filtered.</p> : null}
    <div className="admin-table-scroll admin-paired-table-scroll" role="region" aria-label="Combined checklist examples" tabIndex={0}>
      <table className="admin-table admin-paired-checklist-table">
        <caption className="visually-hidden">Combined outcome for each stable checklist example, with engine and effective results per recording</caption>
        <thead><tr><th scope="col">Check</th><th scope="col">Checklist example</th><th scope="col">Combined outcome</th><th scope="col">Recording outcomes and target provenance</th></tr></thead>
        <tbody>{checklist.items.flatMap(item => item.examples.map(example => <tr key={`${item.item_id}:${example.example_id}`}>
          <th scope="row"><strong>Item {item.item_id}</strong></th>
          <td><strong>{example.source_text || 'Checklist example'}</strong>
            <small>Example ID: <code>{example.example_id}</code></small>
            <small>{example.scope === 'WHOLE_READING' ? 'Whole-reading check' : example.scope === 'GROUPED' ? 'Grouped example' : 'Occurrence example'}
              {example.human_line_number == null ? '' : ` · Workbook line ${example.human_line_number}`}</small>
          </td>
          <td>{example.status == null
            ? <span className="admin-evidence-status admin-evidence-not-applicable">Not paired · whole-reading score</span>
            : <PairedStatus status={example.status} />}</td>
          <td><PairedRecordingOutcomes example={example} readingIndex={readingIndex} /></td>
        </tr>))}</tbody>
      </table>
    </div>
    <section className="admin-paired-calibration" aria-label="Per-recording calibration">
      <h4>Per-recording calibration</h4>
      <p>These counts describe each recording’s evidence. Unresolved examples and affected rubric items are separate counts.</p>
      {calibrations.length ? <div className="admin-table-scroll">
        <table className="admin-table admin-paired-calibration-table">
          <caption className="visually-hidden">Engine and remaining calibration counts for each recording</caption>
          <thead><tr><th scope="col">Recording</th><th scope="col">Engine unresolved examples</th><th scope="col">Remaining unresolved examples</th>
            <th scope="col">Engine affected items</th><th scope="col">Remaining affected items</th><th scope="col">Unsupported examples / items</th><th scope="col">Not applicable examples / items</th></tr></thead>
          <tbody>{calibrations.map(recording => <tr key={recording.reading_number}>
            <th scope="row">Reading {recording.reading_number}</th>
            <td>{recording.engine_unresolved_examples}</td><td>{recording.remaining_unresolved_examples}</td>
            <td>{recording.engine_affected_items}</td><td>{recording.remaining_affected_items}</td>
            <td>{recording.unsupported_examples} / {recording.unsupported_items}</td>
            <td>{recording.not_applicable_examples} / {recording.not_applicable_items}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p>No calibration details are available for this reading.</p>}
    </section>
  </section>
}

function PairedRecordingOutcomes({ example, readingIndex }: { example: PairedChecklistExample; readingIndex?: number }) {
  const readings = example.readings.filter(reading => readingIndex === undefined || reading.reading_number === readingIndex)
  if (!readings.length) return <p className="admin-checklist-unavailable">No recording outcome is available for the selected reading.</p>
  return <ul className="admin-paired-recording-outcomes">{readings.map(reading => <li key={reading.reading_number}>
    <strong>Reading {reading.reading_number}</strong>
    <span><small>Engine</small> <PairedStatus status={reading.engine.status} /></span>
    <span><small>Effective</small> <PairedStatus status={reading.effective.status} /></span>
    {reading.engine.reason ? <small>Engine reason: {reading.engine.reason}</small> : null}
    {reading.effective.reason ? <small>Effective reason: {reading.effective.reason}</small> : null}
    {reading.engine.unsupported || reading.effective.unsupported ? <small>Unsupported detector evidence is retained as unresolved.</small> : null}
    {reading.targets.length ? <ul className="admin-paired-targets">{reading.targets.map(target => <li key={target.target_occurrence_id}>
      <strong>Target ID: <code>{target.target_occurrence_id}</code></strong>
      <small>Engine finding: {target.engine_outcome}{target.engine_reason ? ` · ${target.engine_reason}` : ''}</small>
      <small>Effective finding: {target.effective_outcome}{target.effective_reason ? ` · ${target.effective_reason}` : ''}</small>
      {target.accepted_provenance.length ? <ul>{target.accepted_provenance.map((provenance, index) => <li key={`${provenance.source}:${provenance.review_id ?? provenance.artifact_sha256 ?? index}`}>
        <small>Accepted evidence: {provenance.source === 'EXPERT_REVIEW' ? 'Expert review' : 'Azure recovery clip'}</small>
        {provenance.review_id ? <small>Review ID: <code>{provenance.review_id}</code></small> : null}
        {provenance.artifact_sha256 ? <small>Artifact SHA-256: <code>{provenance.artifact_sha256}</code></small> : null}
      </li>)}</ul> : null}
    </li>)}</ul> : null}
  </li>)}</ul>
}

function PairedStatus({ status }: { status: PairedOutcome['status'] }) {
  const modifier = status === 'CORRECT' ? 'correct'
    : status === 'ERROR' ? 'error'
    : status === 'UNRESOLVED' ? 'unresolved' : 'not-applicable'
  const label = status === 'CORRECT' ? 'Correct' : status === 'ERROR' ? 'Error'
    : status === 'UNRESOLVED' ? 'Unresolved' : 'Not applicable'
  return <span className={`admin-evidence-status admin-evidence-${modifier}`}>{label}</span>
}

function PooledScoreExplanation({ itemId, isSpecial, summaries, requiredReadingIndices, readingIndex, savedBand, pairedChecklistPresent }: {
  itemId: number
  isSpecial: boolean
  summaries: Summary[]
  requiredReadingIndices: number[]
  readingIndex?: number
  savedBand: string | null | undefined
  pairedChecklistPresent: boolean
}) {
  const backendScore = summaries.find(summary => summary.whole_reading_score != null)?.whole_reading_score
  const explicitlyUnscored = summaries.find(summary => summary.item_status === 'UNSCORED')
  if (pairedChecklistPresent && !isSpecial) {
    return <p>Per-recording counts appear above. Review the Combined assessment section for the once-per-example cross-recording result.</p>
  }
  if (explicitlyUnscored) {
    const reason = explicitlyUnscored.unscored_reason
    const reasonText = reason ? unscoredReasonLabel(reason) : 'the saved status is unscored, but no reason was recorded'
    const unresolved = summaries.reduce((total, summary) => total + unresolvedCount(summary), 0)
    if (reason === 'EVIDENCE_INCOMPLETE' && !isSpecial && readingIndex === undefined && requiredReadingIndices.length
      && requiredReadingIndices.every(index => summaries.some(summary =>
        summary.reading_index === index && summary.details_available && summary.applicable_examples != null))) {
      const correct = summaries.reduce((total, summary) => total + summary.correct_examples, 0)
      const errors = summaries.reduce((total, summary) => total + summary.error_examples, 0)
      const applicable = summaries.reduce((total, summary) => total + (summary.applicable_examples ?? 0), 0)
      return <div><strong>Band withheld</strong>
        <p>{correct + errors} of {applicable} applicable examples were resolved across the required readings.</p>
        <p>{correct} correct · {errors} confirmed errors · {unresolved} unresolved</p>
        <p>A band requires a confirmed result for every applicable example.</p>
      </div>
    }
    const prefix = isSpecial ? 'Checklist counts do not determine this special score. ' : ''
    const resultLabel = reason === 'EVIDENCE_INCOMPLETE' ? 'Band withheld' : 'No calculated band'
    return <div><strong>{prefix}{resultLabel}: {reasonText}.</strong>
      {unresolved ? <p>{unresolved} unresolved example{unresolved === 1 ? '' : 's'} {unresolved === 1 ? 'is' : 'are'} recorded.</p> : null}
    </div>
  }
  if (isSpecial) {
    if (!backendScore) return <p className="admin-checklist-unavailable">This item uses special scoring; checklist counts do not determine its band. The pooled score breakdown is unavailable{savedBand ? ` (saved band ${savedBand})` : ''}.</p>
    if ((itemId === 47 || itemId === 55) && backendScore.kind === 'INCIDENCE') {
      if (backendScore.errors == null || !Number.isInteger(backendScore.errors) || backendScore.errors < 0) {
        return <p className="admin-checklist-unavailable">Pooled incidence count unavailable. Checklist counts do not determine this band.</p>
      }
      const calculatedBand = backendScore.errors === 0 ? 'Perfect' : backendScore.errors === 1 ? 'Needs Improvement' : 'Unclear'
      return <p>{backendScore.errors} error event{backendScore.errors === 1 ? '' : 's'} across all readings. Rule: 0 = Perfect, 1 = Needs Improvement, 2+ = Unclear. <strong>Calculated {calculatedBand}; saved {savedBand ?? 'band unavailable'}.</strong></p>
    }
    if (itemId === 48 && backendScore.kind === 'PERCENTAGE') {
      if (backendScore.correct == null || backendScore.total == null || !Number.isInteger(backendScore.correct)
        || !Number.isInteger(backendScore.total) || backendScore.correct < 0 || backendScore.total <= 0 || backendScore.correct > backendScore.total) {
        return <p className="admin-checklist-unavailable">Pooled measured-vowel score unavailable. Checklist counts do not determine this band.</p>
      }
      const percentage = backendScore.correct / backendScore.total
      const calculatedBand = percentage >= 1 ? 'Perfect' : percentage >= 0.8 ? 'Good' : percentage >= 0.5 ? 'Needs Improvement' : 'Unclear'
      return <p>{backendScore.correct} / {backendScore.total} measured vowel events with no error = {formatPercent(percentage)}. <strong>Calculated {calculatedBand}; saved {savedBand ?? 'band unavailable'}.</strong></p>
    }
    return <p className="admin-checklist-unavailable">The special-score breakdown did not match this item. Checklist counts do not determine its band.</p>
  }

  if (readingIndex !== undefined) return <p className="admin-checklist-unavailable">Pooled calculation unavailable while one reading is selected. Choose All readings to see the saved-band calculation.</p>
  const byReading = new Map(summaries.map(summary => [summary.reading_index, summary]))
  if (!requiredReadingIndices.length) return <p className="admin-checklist-unavailable">Required readings are unknown, so the pooled calculation is unavailable.</p>
  const missing = requiredReadingIndices.filter(index => !byReading.has(index))
  if (missing.length) return <p className="admin-checklist-unavailable">Checklist snapshot unavailable for {missing.map(index => `Reading ${index}`).join(', ')}; no pooled calculation can be shown.</p>
  const readingSummaries = requiredReadingIndices.map(index => byReading.get(index)!)
  if (readingSummaries.some(summary => !summary.details_available || summary.checklist_examples == null || summary.applicable_examples == null)) {
    return <p className="admin-checklist-unavailable">Complete checklist counts are unavailable for all required readings; no pooled calculation can be shown.</p>
  }
  const unresolved = readingSummaries.reduce((total, summary) => total + unresolvedCount(summary), 0)
  const markedIncomplete = readingSummaries.some(summary => summary.item_status === 'UNSCORED' && summary.unscored_reason === 'EVIDENCE_INCOMPLETE')
  if (unresolved > 0 || markedIncomplete) {
    return <div><strong>Band withheld: {unresolved} unresolved example{unresolved === 1 ? '' : 's'} across all required readings.</strong>
      <p>Review the examples for details.</p></div>
  }
  const mismatchedCounts = readingSummaries.some(summary => summary.correct_examples + summary.error_examples !== summary.applicable_examples)
  if (mismatchedCounts) return <p className="admin-checklist-unavailable">Resolved example counts do not match the applicable total, so no pooled calculation can be shown.</p>
  const correct = readingSummaries.reduce((total, summary) => total + summary.correct_examples, 0)
  const applicable = readingSummaries.reduce((total, summary) => total + summary.applicable_examples!, 0)
  if (applicable <= 0) return <p className="admin-checklist-unavailable">No applicable examples; the pooled checklist percentage is undefined.</p>
  const percentage = correct / applicable
  const calculatedBand = percentage >= 1 ? 'Perfect' : percentage >= 0.8 ? 'Good' : percentage >= 0.5 ? 'Needs Improvement' : 'Unclear'
  return <p>{correct} / {applicable} applicable examples = {formatPercent(percentage)}. <strong>Calculated {calculatedBand}; saved {savedBand ?? 'band unavailable'}.</strong></p>
}

function unresolvedCount(summary: Summary): number {
  const reported = summary.unresolved_examples ?? summary.uncertain_examples
  const named = summary.checklist_examples?.filter(example => example.status === 'UNRESOLVED').length ?? 0
  return Math.max(reported, named)
}

function unscoredReasonLabel(reason: NonNullable<Summary['unscored_reason']>): string {
  switch (reason) {
    case 'UNSUPPORTED': return 'this feature cannot be assessed yet'
    case 'AMBIGUOUS': return 'the result was not clear enough'
    case 'UNASSESSABLE': return 'there was not enough usable evidence'
    case 'INCOMPLETE': return 'the assessment was incomplete'
    case 'EVIDENCE_INCOMPLETE': return 'checklist evidence was incomplete'
    case 'NO_TARGETS': return 'this passage has no examples for the item'
    case 'NOT_APPLICABLE': return 'all examples were not applicable'
    case 'TARGET_RECONCILIATION': return 'the examples could not be assessed reliably'
  }
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1).replace(/\.0$/, '')}%`
}

function checklistScopeLabel(scope: ChecklistExample['scope']): string {
  switch (scope) {
    case 'OCCURRENCE': return 'Occurrence scope'
    case 'GROUPED': return 'Grouped scope'
    case 'WHOLE_READING': return 'Whole-reading scope'
  }
}

function checklistStatusLabel(status: ChecklistExample['status']): string {
  switch (status) {
    case 'CORRECT': return 'Correct'
    case 'ERROR': return 'Error'
    case 'UNRESOLVED': return 'Unresolved'
    case 'NOT_APPLICABLE': return 'Not applicable'
  }
}

export function ResultFindingsTable({ errors, uncertainties, readingIndex, loading = false, error = '', available = true }: {
  errors: ErrorDetail[]
  uncertainties: UncertaintyDetail[]
  readingIndex?: number
  loading?: boolean
  error?: string
  available?: boolean
}) {
  // Retained for callers that still consume the historical table presentation.
  // The admin result panel renders these same finding details inside the matrix.
  const rows = [...errors.map(row => ({ ...row, outcome: 'ERROR' as const })), ...uncertainties]
    .filter(row => readingIndex === undefined || row.reading_index === readingIndex)
    .sort((a, b) => a.reading_index - b.reading_index || a.item_id - b.item_id || a.target_occurrence_id.localeCompare(b.target_occurrence_id))
  return <div className="admin-table-scroll"><table className="admin-table admin-error-details-table">
    <caption className="visually-hidden">Persisted errors and uncertainty by reading</caption>
    <thead><tr><th scope="col">Reading</th><th scope="col">Check</th><th scope="col">Outcome</th><th scope="col">Target example</th><th scope="col">Reference position</th><th scope="col">Context</th><th scope="col">Expected</th><th scope="col">Observed</th><th scope="col">Finding detail</th></tr></thead>
    <tbody>
      {rows.map(row => <tr key={rowKey(row)}>
        <td>Reading {row.reading_index}</td>
        <td><strong>{row.item_id}. {row.item_label}</strong>{!row.scored_in_report ? <small>Check not scored in saved report</small> : null}
          {row.supplementary ? <small>{row.supplementary_label || 'Supplementary feedback · excluded from primary grade'}</small> : null}
          {row.assessment_basis === 'PROVISIONAL_SENTENCE_STRESS' ? <small>Provisional sentence-stress detector; not validated against expert judgments.</small> : null}</td>
        <td><span className={`admin-finding-outcome ${row.outcome === 'ERROR' ? 'admin-finding-error' : 'admin-finding-uncertain'}`}>{detectorFindingLabel(row)}</span></td>
        <td><strong>{row.example || 'Word / span not localized'}</strong></td>
        <td className="admin-result-reference-position">{resultFindingLocation(row)}</td>
        <td>{row.context && row.context !== row.example ? row.context : 'Context not recorded'}</td>
        <td>{row.expected || 'Not recorded'}</td><td>{row.observed || 'Not recorded'}</td>
        <td title={row.reason_code ?? undefined}>{row.reason}
          <details className="admin-result-target-id"><summary>Technical target ID</summary><code>{row.target_occurrence_id}</code></details></td>
      </tr>)}
      {!rows.length ? <tr><td colSpan={9} className="admin-table-message">
        {loading ? 'Loading result details…' : error ? 'Result details could not be loaded.' : available
          ? 'No stored error or uncertainty rows on this page. This does not establish complete correctness; check coverage above and any remaining pages.'
          : 'Detailed results are unavailable.'}
      </td></tr> : null}
    </tbody>
  </table></div>
}

function sumOptional(left?: number | null, right?: number | null): number | undefined {
  return left === undefined || left === null || right === undefined || right === null ? undefined : left + right
}

function summaryCoverage(left: Summary, right: Summary): number | null | undefined {
  if (left.applicable_examples == null || right.applicable_examples == null) return undefined
  const applicable = left.applicable_examples + right.applicable_examples
  return applicable === 0 ? null
    : (left.correct_examples + right.correct_examples + left.error_examples + right.error_examples) / applicable
}
