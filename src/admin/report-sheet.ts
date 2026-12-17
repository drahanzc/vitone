import type { AssessmentResultDetails } from './admin-api'

type Summary = AssessmentResultDetails['item_summaries'][number]
export type SheetStatus = NonNullable<Summary['checklist_examples']>[number]['status']
type ChecklistRow = NonNullable<Summary['checklist_examples']>[number]

export type SheetReading = {
  readingNumber: number
  status: SheetStatus
  reason: string
  targetIds: string[]
}

export type FindingRow = {
  key: string
  itemId: number
  itemLabel: string
  example: string
  line: number | null
  /** Passage word id such as `word-6` (first target's word), or '' when the example is not one word. */
  wordId: string
  scope: ChecklistRow['scope']
  readings: SheetReading[]
  /** The readings disagree with each other. */
  mixed: boolean
}

/** Per-reading scoring: every reading's example counts on its own. */
export function readingCounts(rows: FindingRow[]): Record<SheetStatus, number> {
  const counts: Record<SheetStatus, number> = { CORRECT: 0, ERROR: 0, UNRESOLVED: 0, NOT_APPLICABLE: 0 }
  for (const row of rows) for (const reading of row.readings) counts[reading.status] += 1
  return counts
}

export type ItemRow = {
  itemId: number
  label: string
  band: string
  correct: number
  error: number
  unresolved: number
  notApplicable: number
  examples: number
  percent: number | null
}

export type StatusFilter = 'all' | 'error' | 'unresolved' | 'mixed'

export const STATUS_LABEL: Record<SheetStatus, string> = {
  CORRECT: 'Correct',
  ERROR: 'Error',
  UNRESOLVED: 'Unresolved',
  NOT_APPLICABLE: 'N/A',
}

/** `target_not_top_nbest_candidate` -> `Target not top nbest candidate`. */
export function humanReason(reason: string | null | undefined): string {
  if (!reason) return ''
  const text = reason.replaceAll('_', ' ').trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function itemLabels(summaries: Summary[], nonPerfect: AssessmentResultDetails['non_perfect_items'] = []): Map<number, string> {
  const labels = new Map<number, string>()
  for (const summary of summaries) labels.set(summary.item_id, summary.item_label)
  for (const item of nonPerfect) if (!labels.has(item.item_id)) labels.set(item.item_id, item.item_label)
  return labels
}

export function buildFindingRows(data: Pick<AssessmentResultDetails, 'item_summaries' | 'non_perfect_items'>): FindingRow[] {
  const labels = itemLabels(data.item_summaries, data.non_perfect_items)
  const byExample = new Map<string, FindingRow>()
  const summaries = [...data.item_summaries].sort((a, b) => a.item_id - b.item_id || a.reading_index - b.reading_index)
  for (const summary of summaries) {
    const wordByTarget = new Map((summary.target_details ?? []).map(detail => [detail.target_occurrence_id, detail.word_id ?? '']))
    for (const entry of summary.checklist_examples ?? []) {
      const key = `${summary.item_id}:${entry.example_id}`
      const row = byExample.get(key) ?? {
        key,
        itemId: summary.item_id,
        itemLabel: labels.get(summary.item_id) ?? `Item ${summary.item_id}`,
        example: entry.source_text || 'Checklist example',
        line: entry.human_line_number ?? null,
        wordId: entry.target_occurrence_ids.map(id => wordByTarget.get(id)).find(Boolean) ?? '',
        scope: entry.scope,
        readings: [],
        mixed: false,
      }
      row.readings.push({
        readingNumber: entry.reading_number,
        status: entry.status,
        reason: humanReason(entry.reason),
        targetIds: entry.target_occurrence_ids,
      })
      byExample.set(key, row)
    }
  }
  const rows = [...byExample.values()].map(row => {
    row.readings.sort((a, b) => a.readingNumber - b.readingNumber)
    row.mixed = new Set(row.readings.map(reading => reading.status)).size > 1
    return row
  })
  // Grouped by item; inside an item, by workbook line, then passage word order, then example text.
  return rows.sort((a, b) => a.itemId - b.itemId
    || (a.line ?? Infinity) - (b.line ?? Infinity)
    || wordNumber(a.wordId) - wordNumber(b.wordId)
    || a.example.localeCompare(b.example))
}

/** `word-266` -> 266; rows without a word id sort last. */
export function wordNumber(wordId: string): number {
  const match = /(\d+)$/.exec(wordId)
  return match ? Number(match[1]) : Infinity
}

export function buildItemRows(rows: FindingRow[], data: Pick<AssessmentResultDetails, 'item_summaries' | 'non_perfect_items'>): ItemRow[] {
  const labels = itemLabels(data.item_summaries, data.non_perfect_items)
  const bands = new Map<number, string>()
  for (const item of data.non_perfect_items ?? []) bands.set(item.item_id, item.band)
  for (const summary of data.item_summaries) if (summary.band && !bands.has(summary.item_id)) bands.set(summary.item_id, summary.band)
  const unscored = new Map<number, string>()
  for (const summary of data.item_summaries) if (summary.item_status === 'UNSCORED') unscored.set(summary.item_id, summary.unscored_reason === 'EVIDENCE_INCOMPLETE' ? 'Insufficient evidence' : 'Not scored')
  const ids = [...new Set([...labels.keys(), ...rows.map(row => row.itemId)])].sort((a, b) => a - b)
  return ids.map(itemId => {
    const own = rows.filter(row => row.itemId === itemId)
    const counts = readingCounts(own)
    const correct = counts.CORRECT
    const error = counts.ERROR
    const resolved = correct + error
    return {
      itemId,
      label: labels.get(itemId) ?? `Item ${itemId}`,
      band: bands.get(itemId) ?? unscored.get(itemId) ?? (own.length ? 'No band' : '—'),
      correct,
      error,
      unresolved: counts.UNRESOLVED,
      notApplicable: counts.NOT_APPLICABLE,
      examples: own.reduce((total, row) => total + row.readings.length, 0),
      percent: resolved > 0 ? Math.round((correct / resolved) * 100) : null,
    }
  })
}

export function filterRows(rows: FindingRow[], filter: StatusFilter, query: string): FindingRow[] {
  const needle = query.trim().toLowerCase()
  return rows.filter(row => {
    if (filter === 'error' && !row.readings.some(reading => reading.status === 'ERROR')) return false
    if (filter === 'unresolved' && !row.readings.some(reading => reading.status === 'UNRESOLVED')) return false
    if (filter === 'mixed' && !row.mixed) return false
    if (!needle) return true
    return `${row.itemId} ${row.itemLabel} ${row.example} ${row.line ?? ''}`.toLowerCase().includes(needle)
  })
}

function csvCell(value: string | number | null): string {
  const text = value == null ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function findingsCsv(rows: FindingRow[], readingNumbers: number[]): string {
  const header = ['Item', 'Check', 'Example', 'Line', 'Word ID',
    ...readingNumbers.flatMap(n => [`R${n} result`, `R${n} reason`])]
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) {
    const cells: Array<string | number | null> = [row.itemId, row.itemLabel, row.example, row.line, row.wordId]
    for (const n of readingNumbers) {
      const reading = row.readings.find(entry => entry.readingNumber === n)
      cells.push(reading ? STATUS_LABEL[reading.status] : '', reading?.reason ?? '')
    }
    lines.push(cells.map(csvCell).join(','))
  }
  return lines.join('\n') + '\n'
}
