import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import { getAssessmentLinks, getLinkComparison, type ComparisonResult, type ComparisonRow, type LinkComparison } from './admin-api'
import { useCenterAuth } from './center-auth-context'
import './comparison.css'

type Status = NonNullable<ComparisonResult['r1']>

const CELL: Record<Status, { text: string; className: string; label: string }> = {
  CORRECT: { text: '1', className: 'is-correct', label: 'Correct' },
  ERROR: { text: '0', className: 'is-error', label: 'Error' },
  UNRESOLVED: { text: '?', className: 'is-unresolved', label: 'Unresolved' },
  NOT_APPLICABLE: { text: '–', className: 'is-na', label: 'Not applicable' },
}

function cells(result: ComparisonResult): (Status | undefined)[] {
  return [result.r1 ?? undefined, result.r2 ?? undefined]
}

function sentenceLabel(row: ComparisonRow): string {
  return row.sentence_number == null ? 'All' : String(row.sentence_number)
}

/** True when the students' saved outcomes are not all the same, so the row is worth discussing. */
function rowDiffers(row: ComparisonRow): boolean {
  const seen = new Set<Status>()
  for (const result of row.results) for (const status of cells(result)) if (status && status !== 'NOT_APPLICABLE') seen.add(status)
  return seen.size > 1
}

function tabSeparated(data: LinkComparison, rows: ComparisonRow[]): string {
  const header = ['Sentence #', 'Phonological / check item', 'Example', ...data.students.flatMap(student => [`${student.learner_reference} R1`, `${student.learner_reference} R2`])]
  const lines = rows.map(row => [
    sentenceLabel(row),
    `${row.item_id} | ${row.item_label}`,
    row.example,
    ...row.results.flatMap(result => cells(result).map(status => (status ? CELL[status].text : ''))),
  ])
  return [header, ...lines].map(line => line.map(value => value.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
}

export function AdminComparisonPage() {
  const { id } = useParams()
  const { session, updateSession } = useCenterAuth()
  const [data, setData] = useState<LinkComparison | null>(null)
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')
  const [onlyDifferences, setOnlyDifferences] = useState(false)
  const [groupByItem, setGroupByItem] = useState(true)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!id || !session) return
    const controller = new AbortController()
    getLinkComparison(id, session, updateSession, controller.signal)
      .then(value => { setData(value); setError('') })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The comparison could not be loaded.')
      })
    getAssessmentLinks(session, updateSession)
      .then(links => { if (!controller.signal.aborted) setTitle(links.find(link => link.id === id)?.title ?? '') })
      .catch(() => undefined)
    return () => controller.abort()
  }, [id, session, updateSession])

  // The API orders rows by sentence. A stable sort by item keeps sentence order inside each item.
  const rows = useMemo(() => {
    if (!data) return []
    const visible = onlyDifferences ? data.rows.filter(rowDiffers) : data.rows
    return groupByItem ? [...visible].sort((left, right) => left.item_id - right.item_id) : visible
  }, [data, onlyDifferences, groupByItem])
  const errorTotals = useMemo(() => data?.students.map((_, index) => {
    const totals = [0, 0]
    for (const row of data.rows) cells(row.results[index]).forEach((status, reading) => { if (status === 'ERROR') totals[reading] += 1 })
    return totals
  }) ?? [], [data])

  function groupErrors(group: ComparisonRow[], studentIndex: number): number[] {
    const totals = [0, 0]
    for (const row of group) cells(row.results[studentIndex]).forEach((status, reading) => { if (status === 'ERROR') totals[reading] += 1 })
    return totals
  }

  async function copyTable() {
    if (!data) return
    try {
      await navigator.clipboard.writeText(tabSeparated(data, rows))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setError('The table could not be copied. Select it manually instead.')
    }
  }

  return (
    <main className="admin-page comparison-page">
      <section className="admin-page-heading">
        <div>
          <Link to="/admin/assessments" className="admin-text-link">← Back to assessments</Link>
          <h1>Student comparison{title ? ` · ${title}` : ''}</h1>
          <p>Saved findings for every completed student, one row per checked example.</p>
        </div>
        <div className="admin-heading-actions">
          <label className="comparison-toggle">
            <input type="checkbox" checked={groupByItem} onChange={event => setGroupByItem(event.currentTarget.checked)} />
            Group by item
          </label>
          <label className="comparison-toggle">
            <input type="checkbox" checked={onlyDifferences} onChange={event => setOnlyDifferences(event.currentTarget.checked)} />
            Only rows where students differ
          </label>
          <button className="admin-outline-button" type="button" disabled={!data?.rows.length} onClick={() => void copyTable()}>{copied ? 'Copied' : 'Copy for Sheets'}</button>
        </div>
      </section>
      {error ? <div className="admin-error-banner" role="alert">{error}</div> : null}
      {!data && !error ? <div className="admin-panel admin-table-message">Loading comparison…</div> : null}
      {data && !data.students.length ? <div className="admin-empty-state admin-panel"><h3>No completed submissions</h3><p>Results appear here once students finish their assessments.</p></div> : null}
      {data?.truncated ? <div className="admin-error-banner" role="status">Only the first {data.students.length} completed students are shown.</div> : null}
      {data?.students.length ? (
        <>
          <ul className="comparison-legend" aria-label="Legend">
            {(Object.keys(CELL) as Status[]).map(status => <li key={status}><span className={`comparison-cell ${CELL[status].className}`}>{CELL[status].text}</span>{CELL[status].label}</li>)}
            <li><span className="comparison-cell">&nbsp;</span>Not recorded</li>
          </ul>
          <div className="admin-panel comparison-scroll">
            <div className="comparison-slide">
            <table className="comparison-table">
              <thead>
                <tr>
                  <th rowSpan={2} className="comparison-sticky comparison-col-sentence">Sentence #</th>
                  <th rowSpan={2} className="comparison-sticky comparison-col-item">Phonological / check item</th>
                  <th rowSpan={2} className="comparison-sticky comparison-col-example">Example</th>
                  {data.students.map(student => <th key={student.assessment_id} colSpan={2} className="comparison-student">
                    <Link className="comparison-student-name comparison-monitor-link" to={`/admin/monitor/${encodeURIComponent(student.assessment_id)}`} aria-label={`Open monitor for ${student.learner_reference}`}>{student.learner_reference}</Link>
                  </th>)}
                </tr>
                <tr>{data.students.map(student => ['R1', 'R2'].map(reading => <th key={`${student.assessment_id}-${reading}`} className="comparison-reading">{reading}</th>))}</tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const previous = rows[index - 1]
                  const startsGroup = groupByItem && previous?.item_id !== row.item_id
                  const group = startsGroup ? rows.filter(candidate => candidate.item_id === row.item_id) : []
                  const startsSentence = !groupByItem && index > 0 && previous.sentence_number !== row.sentence_number
                  return (
                    <Fragment key={`${row.item_id}-${row.example_id}`}>
                      {startsGroup ? (
                        <tr className="comparison-group-row">
                          <th colSpan={3} className="comparison-sticky comparison-group-label"><strong>{row.item_id}</strong> | {row.item_label} <span>({group.length})</span></th>
                          {data.students.map((student, studentIndex) => groupErrors(group, studentIndex).map((count, reading) => (
                            <th key={`${student.assessment_id}-${reading}`} className="comparison-group-count" title="Errors (0) in this item">{count || ''}</th>
                          )))}
                        </tr>
                      ) : null}
                      <tr className={startsSentence ? 'comparison-sentence-start' : undefined}>
                        <td className="comparison-sticky comparison-col-sentence">{sentenceLabel(row)}</td>
                        <td className="comparison-sticky comparison-col-item"><strong>{row.item_id}</strong> | {row.item_label}</td>
                        <td className="comparison-sticky comparison-col-example">{row.example}</td>
                        {row.results.map((result, studentIndex) => cells(result).map((status, reading) => (
                          <td key={`${data.students[studentIndex].assessment_id}-${reading}`} className={`comparison-cell ${status ? CELL[status].className : ''}`} title={status ? CELL[status].label : 'Not recorded'}>
                            {status ? CELL[status].text : ''}
                          </td>
                        )))}
                      </tr>
                    </Fragment>
                  )
                })}
                {!rows.length ? <tr><td className="admin-table-message" colSpan={3 + data.students.length * 2}>No rows match this filter.</td></tr> : null}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={3} className="comparison-sticky comparison-col-total">Errors (0) in all rows</th>
                  {errorTotals.map((totals, studentIndex) => totals.map((count, reading) => <th key={`${data.students[studentIndex].assessment_id}-${reading}`}>{count}</th>))}
                </tr>
              </tfoot>
            </table>
            </div>
          </div>
        </>
      ) : null}
    </main>
  )
}
