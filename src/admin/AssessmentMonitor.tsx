import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { retryAssessment, type AssessmentListItem, type CenterSession, getLinkedAssessment } from './admin-api'
import { formatDate, statusName, statusStyle } from './assessment-utils'

type Detail = Awaited<ReturnType<typeof getLinkedAssessment>>
type Checkpoint = NonNullable<Detail['checkpoints']>[number]

/** A compact progress bar: one dot per checkpoint, full details on hover or keyboard focus. */
export function CheckpointProgress({ checkpoints }: { checkpoints: Checkpoint[] }) {
  const isDone = (status: string) => status === 'COMPLETED' || status === 'SUCCEEDED'
  const done = checkpoints.filter(checkpoint => isDone(checkpoint.status)).length
  const failed = checkpoints.some(checkpoint => checkpoint.status === 'FAILED')
  return <div className="admin-progress-wrap">
    <p className="admin-progress-summary" role="status">
      {failed ? 'Stopped at a failed step · ' : ''}{done} of {checkpoints.length} steps complete
    </p>
    <ol className="admin-progress" aria-label="Processing checkpoints">
      {checkpoints.map((checkpoint, index) => {
        const id = `checkpoint-${checkpoint.step}-${checkpoint.reading_index}`
        const tone = statusStyle(checkpoint.status)
        return <li key={id} className={`admin-progress-step ${tone}${index > 0 && isDone(checkpoints[index - 1]!.status) ? ' is-linked' : ''}`}>
          <div className="admin-progress-track">
            <button type="button" className="admin-progress-dot" aria-describedby={`${id}-tip`}
              aria-label={`Step ${checkpoint.step}: ${checkpoint.label}, ${statusName(checkpoint.status)}`}>
              <span>{checkpoint.step}</span>
            </button>
          </div>
          <span className="admin-progress-label" aria-hidden="true">{checkpoint.label}{checkpoint.reading_index > 0 ? ` · R${checkpoint.reading_index}` : ''}</span>
          <div className="admin-progress-tip" role="tooltip" id={`${id}-tip`}>
            <strong>[step-{checkpoint.step}]: {checkpoint.label}</strong>
            <span className={`admin-status ${tone}`}><i />{statusName(checkpoint.status)}</span>
            <p>{checkpoint.reading_index > 0 ? `Reading ${checkpoint.reading_index} · ` : ''}Executions: {checkpoint.executions}</p>
            <p>Started: {formatDate(checkpoint.started_at)}{checkpoint.completed_at ? ` · Finished: ${formatDate(checkpoint.completed_at)}` : ''}</p>
            {checkpoint.error_summary && <p className="admin-checkpoint-error">{checkpoint.error_summary}</p>}
            {checkpoint.status === 'FAILED' && checkpoint.retryable === false && <p className="admin-checkpoint-error">Automatic retry is disabled for this error. Repair the recording or worker configuration before retrying.</p>}
          </div>
        </li>
      })}
    </ol>
  </div>
}

export function AssessmentMonitor({ item, detail, session, updateSession, onQueued, expanded = false }: {
  expanded?: boolean
  item: AssessmentListItem
  detail: Detail | null
  session: CenterSession
  updateSession: (session: CenterSession | null) => void
  onQueued: () => void
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(expanded)
  const [busy, setBusy] = useState(false)
  const [queued, setQueued] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function retry() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await retryAssessment(item.id, session, updateSession)
      setQueued(true)
      void queryClient.invalidateQueries({ queryKey: ['result-details', item.id] })
      onQueued()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not retry processing.')
    } finally {
      setBusy(false)
    }
  }

  return <div>
    {!expanded && <button className="admin-outline-button" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Close monitor' : 'Monitor assessment'}</button>}
    {open && <section className="admin-panel admin-monitor-steps" aria-label={`Assessment monitor for ${item.learner_reference}`}>
      <div className="admin-monitor-steps-heading"><div className="admin-panel-heading"><div><h2>Processing checkpoints</h2></div></div>
        {item.status === 'FAILED' && <button className="admin-primary-button" type="button" disabled={busy || queued} onClick={() => void retry()}>{busy ? 'Queueing…' : queued ? 'Retry queued' : 'Retry assessment'}</button>}
      </div>
      {queued && <p className="admin-monitor-notice" role="status">Retry queued. Processing will resume from saved results.</p>}
      {error && <p className="admin-form-error" role="alert">{error}</p>}
      {detail?.failure_message && !queued && <p className="admin-error-banner" role="alert">{detail.failure_message}</p>}
      <p className="admin-monitor-help">Hover or focus a step for details. Retries resume unfinished steps using saved clips and matching results.</p>
      {detail?.checkpoints?.length ? <CheckpointProgress checkpoints={detail.checkpoints} /> : <p className="admin-monitor-empty">No step checkpoints have been recorded. Assessments processed before checkpoint support do not have historical step details.</p>}
    </section>}
  </div>
}
