import type { AssessmentResultDetails } from './admin-api'

type Summary = AssessmentResultDetails['item_summaries'][number]
export type SheetStatus = NonNullable<Summary['checklist_examples']>[number]['status']
type ChecklistRow = NonNullable<Summary['checklist_examples']>[number]
type ChecklistTargetDetail = NonNullable<Summary['target_details']>[number]
export type AzureWordResponse = NonNullable<ChecklistTargetDetail['azure_word_responses']>[number]

export type SheetReading = {
  readingNumber: number
  status: SheetStatus
  /** The student left this example's word out of this reading. */
  omitted: boolean
  reason: string
  targetIds: string[]
  azureWordResponses: AzureWordResponse[]
  /** Request key of the saved short-clip recovery response behind this reading's verdict, if one exists. */
  recoveryRequestKey: string | null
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

export const OMISSION_LABEL = 'Omission'

export const STATUS_LABEL: Record<SheetStatus, string> = {
  CORRECT: 'Correct',
  ERROR: 'Error',
  UNRESOLVED: 'Unresolved',
  NOT_APPLICABLE: 'N/A',
}

/** `target_not_top_nbest_candidate` -> `Target not top nbest candidate`. */
const REASON_LABEL: Record<string, string> = {
  target_word_alignment_unassessable: 'Word omitted or not recognized in the recording',
}

export function humanReason(reason: string | null | undefined): string {
  if (!reason) return ''
  if (REASON_LABEL[reason]) return REASON_LABEL[reason]
  const text = reason.replaceAll('_', ' ').trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function itemLabels(summaries: Summary[], nonPerfect: AssessmentResultDetails['non_perfect_items'] = []): Map<number, string> {
  const labels = new Map<number, string>()
  for (const summary of summaries) labels.set(summary.item_id, summary.item_label)
  for (const item of nonPerfect) if (!labels.has(item.item_id)) labels.set(item.item_id, item.item_label)
  return labels
}

const AMBIGUOUS_WORD_ALIGNMENT = 'target_word_alignment_ambiguous'
const ALIGNMENT_FALLBACK_REASON = 'The app could not link this passage word to a specific word in Azure’s transcript. The sound remains unassessed.'

export function formatAudioWindow(window: number[] | null | undefined): string | null {
  if (!window || window.length !== 2 || !window.every(value => Number.isFinite(value) && value >= 0) || window[1]! < window[0]!) return null
  const startSeconds = window[0]! / 10_000_000
  const endSeconds = window[1]! / 10_000_000
  return `${startSeconds.toFixed(2)}–${endSeconds.toFixed(2)} s`
}

export function azureWordResponsePreview(response: unknown): { word: string | null; readingWindow: string | null } {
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

function resolveExampleReason(
  entry: ChecklistRow,
  targetDetails: ChecklistTargetDetail[],
  findingReasonsByTarget: Map<string, string[]>,
  recovered: Map<string, string>,
): string {
  // A clip recheck replaced the original finding: its verdict is the reported one, so explain that, not the original blocker.
  const recheck = entry.target_occurrence_ids.map(id => recovered.get(id)).find(Boolean)
  if (recheck) return recheck

  if (entry.reason === AMBIGUOUS_WORD_ALIGNMENT) {
    const explanation = targetDetails.map(detail => detail.alignment_explanation?.trim()).find(Boolean)
    return explanation || ALIGNMENT_FALLBACK_REASON
  }
  const findingReasons: string[] = []
  const seen = new Set<string>()
  for (const targetId of entry.target_occurrence_ids) {
    for (const reason of findingReasonsByTarget.get(targetId) ?? []) {
      const trimmed = reason.trim()
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed)
        findingReasons.push(trimmed)
      }
    }
  }
  if (findingReasons.length) return findingReasons.join('; ')
  return humanReason(entry.reason)
}

function collectAzureWordResponses(targetDetails: ChecklistTargetDetail[]): AzureWordResponse[] {
  const responses: AzureWordResponse[] = []
  const seen = new Set<string>()
  for (const detail of targetDetails) {
    for (const entry of detail.azure_word_responses ?? []) {
      const key = `${entry.observed_word_index}:${entry.alignment_status}`
      if (!seen.has(key)) {
        seen.add(key)
        responses.push(entry)
      }
    }
  }
  return responses
}

export function buildFindingRows(
  data: Pick<AssessmentResultDetails, 'item_summaries' | 'non_perfect_items'> & Partial<Pick<AssessmentResultDetails, 'errors' | 'uncertainties' | 'recovery_decisions' | 'omissions'>>,
): FindingRow[] {
  const omitted = new Set((data.omissions ?? []).map(omission => `${omission.item_id}:${omission.example_id}:${omission.reading_number}`))
  const labels = itemLabels(data.item_summaries, data.non_perfect_items)
  const findingsByReadingItem = new Map<string, Map<string, string[]>>()
  for (const finding of [...(data.errors ?? []), ...(data.uncertainties ?? [])]) {
    if (!finding.reason?.trim()) continue
    const readingItemKey = `${finding.reading_index}:${finding.item_id}`
    const byTarget = findingsByReadingItem.get(readingItemKey) ?? new Map<string, string[]>()
    const list = byTarget.get(finding.target_occurrence_id) ?? []
    list.push(finding.reason)
    byTarget.set(finding.target_occurrence_id, list)
    findingsByReadingItem.set(readingItemKey, byTarget)
  }

  // `reading:item:target` -> why the Azure clip recheck gave the verdict now in the report.
  const recoveredByTarget = new Map<string, Map<string, string>>()
  for (const decision of data.recovery_decisions ?? []) {
    if (decision.state !== 'recovered' || decision.item_id == null || !decision.target_occurrence_id) continue
    const key = `${decision.reading_number}:${decision.item_id}`
    const byTarget = recoveredByTarget.get(key) ?? new Map<string, string>()
    const was = decision.original_blocker ? ` (originally: ${humanReason(decision.original_blocker).toLowerCase()})` : ''
    byTarget.set(decision.target_occurrence_id, `Azure clip recheck: ${decision.explanation?.trim() || humanReason(decision.reason).toLowerCase()}${was}`)
    recoveredByTarget.set(key, byTarget)
  }

  // `reading:item` -> target -> request key of its saved recovery response (a recovered verdict wins over an inconclusive one).
  const requestKeysByTarget = new Map<string, Map<string, string>>()
  const decisions = [...(data.recovery_decisions ?? [])].sort((a, b) => Number(a.state === 'recovered') - Number(b.state === 'recovered'))
  for (const decision of decisions) {
    if (!decision.request_key || decision.item_id == null || !decision.target_occurrence_id) continue
    if (decision.state !== 'recovered' && decision.state !== 'inconclusive') continue
    const key = `${decision.reading_number}:${decision.item_id}`
    const byTarget = requestKeysByTarget.get(key) ?? new Map<string, string>()
    byTarget.set(decision.target_occurrence_id, decision.request_key)
    requestKeysByTarget.set(key, byTarget)
  }

  const byExample = new Map<string, FindingRow>()
  const summaries = [...data.item_summaries].sort((a, b) => a.item_id - b.item_id || a.reading_index - b.reading_index)
  for (const summary of summaries) {
    const detailsByTarget = new Map((summary.target_details ?? []).map(detail => [detail.target_occurrence_id, detail]))
    const findingReasonsByTarget = findingsByReadingItem.get(`${summary.reading_index}:${summary.item_id}`) ?? new Map<string, string[]>()
    for (const entry of summary.checklist_examples ?? []) {
      const key = `${summary.item_id}:${entry.example_id}`
      const targetDetails = entry.target_occurrence_ids
        .map(id => detailsByTarget.get(id))
        .filter((detail): detail is ChecklistTargetDetail => Boolean(detail))
      const row = byExample.get(key) ?? {
        key,
        itemId: summary.item_id,
        itemLabel: labels.get(summary.item_id) ?? `Item ${summary.item_id}`,
        example: entry.source_text || 'Checklist example',
        line: entry.human_line_number ?? null,
        wordId: targetDetails.map(detail => detail.word_id ?? '').find(Boolean) ?? '',
        scope: entry.scope,
        readings: [],
        mixed: false,
      }
      row.readings.push({
        readingNumber: entry.reading_number,
        status: entry.status,
        omitted: omitted.has(`${summary.item_id}:${entry.example_id}:${entry.reading_number}`),
        reason: resolveExampleReason(entry, targetDetails, findingReasonsByTarget, recoveredByTarget.get(`${summary.reading_index}:${summary.item_id}`) ?? new Map<string, string>()),
        targetIds: entry.target_occurrence_ids,
        azureWordResponses: collectAzureWordResponses(targetDetails),
        recoveryRequestKey: entry.target_occurrence_ids.map(id => requestKeysByTarget.get(`${summary.reading_index}:${summary.item_id}`)?.get(id)).find(Boolean) ?? null,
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
      cells.push(reading ? `${STATUS_LABEL[reading.status]}${reading.omitted ? ` (${OMISSION_LABEL})` : ''}` : '', reading?.reason ?? '')
    }
    lines.push(cells.map(csvCell).join(','))
  }
  return lines.join('\n') + '\n'
}
