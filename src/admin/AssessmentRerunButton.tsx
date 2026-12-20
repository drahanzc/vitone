import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useReducer, useRef, useState } from 'react'
import { rerunAssessment, type AssessmentListItem, type CenterSession } from './admin-api'
import { initialRerunState, rerunStateReducer } from './rerun-state'

export function AssessmentRerunButton({ item, session, updateSession, onQueued }: {
  item: AssessmentListItem
  session: CenterSession
  updateSession: (session: CenterSession | null) => void
  onQueued: () => void
}) {
  const queryClient = useQueryClient()
  const [{ confirming, busy, error, rebuildWordAlignment }, dispatch] = useReducer(rerunStateReducer, initialRerunState)
  const [passageVersion, setPassageVersion] = useState('')
  const inFlight = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  if (item.status !== 'COMPLETED' && item.status !== 'FAILED') return null

  async function rerun() {
    if (inFlight.current) return
    inFlight.current = true
    dispatch({ type: 'start' })
    try {
      await rerunAssessment(item.id, session, updateSession, {
        rebuild_word_alignment: rebuildWordAlignment,
        passage_version: passageVersion.trim() || undefined,
      })
      // The report is being replaced, so its cached findings are out of date.
      void queryClient.invalidateQueries({ queryKey: ['result-details', item.id] })
      if (mounted.current) {
        dispatch({ type: 'queued' })
        setPassageVersion('')
        onQueued()
      }
    } catch (cause) {
      if (mounted.current) dispatch({ type: 'failed', message: cause instanceof Error ? cause.message : 'The assessment could not be queued. Please try again.' })
    } finally {
      inFlight.current = false
    }
  }

  return <div className="admin-rerun-action">
    {confirming ? <RerunConfirmation busy={busy} passageVersion={passageVersion} onPassageVersionChange={setPassageVersion} rebuildWordAlignment={rebuildWordAlignment}
      onRebuildChange={value => dispatch({ type: 'set-rebuild', value })}
      onConfirm={() => void rerun()} onCancel={() => { setPassageVersion(''); dispatch({ type: 'cancel' }) }}
    /> : <button className="admin-rerun-trigger" type="button" aria-label={`Rerun assessment for ${item.learner_reference}`} onClick={() => dispatch({ type: 'confirm' })}>Rerun assessment</button>}
    {error ? <p className="admin-form-error" role="alert">{error}</p> : null}
  </div>
}

export function RerunConfirmation({ busy, passageVersion, onPassageVersionChange, onConfirm, onCancel }: {
  busy: boolean
  passageVersion: string
  onPassageVersionChange: (value: string) => void
  rebuildWordAlignment: boolean
  onRebuildChange: (value: boolean) => void
  onConfirm: () => void
  onCancel: () => void
}) {
  return <div className="admin-rerun-confirm">
    <p>This replaces the report after recalculating scores from the saved Azure responses: the continuous recognition of each reading and any saved short-clip recovery responses. It never calls Azure. Use a finding&rsquo;s Run recovery button to request new clip responses.</p>
    <label className="admin-rerun-version">
      <span>Immutable passage version (optional)</span>
      <input type="text" value={passageVersion} disabled={busy} maxLength={128}
        aria-label="Immutable passage version"
        placeholder="Keep the assessment’s current version"
        onChange={event => onPassageVersionChange(event.currentTarget.value)} />
    </label>
    <p className="admin-rerun-warning">Enter a version to explicitly rescore against it. A changed version is accepted only when saved transcripts, reference word identities, and timing remain compatible.</p>
    {/* <label className="admin-rerun-option">
      <input type="checkbox" checked={rebuildWordAlignment} disabled={busy} onChange={event => onRebuildChange(event.currentTarget.checked)} />
      Rebuild word alignment
    </label>
    <p className="admin-rerun-warning">If selected, rebuilds word alignment and keeps valid saved pitch from the same reading. Missing pitch cannot be restored by rerunning. Synthetic or incompatible evidence cannot be reused. No audio is processed.</p> */}
    <div className="admin-rerun-buttons">
      <button className="admin-rerun-confirm-button" type="button" disabled={busy} onClick={onConfirm}>{busy ? 'Queueing…' : 'Confirm rerun'}</button>
      <button className="admin-rerun-cancel" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </div>
}
