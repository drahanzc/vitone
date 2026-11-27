import type { components } from '../api-schema'

export type ExpertReviewRow = {
  itemId: number
  sentenceNumber: string
  checkItem: string
  example: string
  reading1: 0 | 1 | null
  reading2: 0 | 1 | null
}

export type ExpertReviewStats = {
  rowCount: number
  correct: number
  errors: number
  unreviewed: number
}

export type ReadingComparison = {
  expert: ExpertReviewStats
  engine: components['schemas']['ResultItemEvidenceSummary'] | undefined
  occurrences: OccurrenceComparison[]
  status: 'not-reviewed' | 'unavailable' | 'coverage-differs' | 'engine-uncertain' | 'not-applicable' | 'ambiguous-key' | 'occurrences-match' | 'occurrences-differ'
}

export type OccurrenceComparison = {
  row: ExpertReviewRow
  expertLabel: 0 | 1 | null
  engine: components['schemas']['ReportChecklistResult'] | undefined
  status: 'not-reviewed' | 'unavailable' | 'ambiguous-key' | 'ambiguous-mapping' | 'engine-uncertain' | 'not-applicable' | 'match' | 'different'
}

export type ItemComparison = {
  itemId: number
  itemLabel: string
  reportItem: components['schemas']['ReportItem'] | undefined
  reading1: ReadingComparison
  reading2: ReadingComparison
}

const EXPECTED_HEADERS = ['Item', 'Sentence #', 'Phonological / check item', 'Example', 'R1', 'R2']
const MAX_EXPERT_CSV_BYTES = 2 * 1024 * 1024

function parseCsvRecords(source: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  let closedQuote = false

  function pushRecord() {
    record.push(field.trim())
    records.push(record)
    record = []
    field = ''
    closedQuote = false
  }

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (character === '"') {
        quoted = false
        closedQuote = true
      } else {
        field += character
      }
      continue
    }

    if (character === '"' && field.length === 0 && !closedQuote) {
      quoted = true
    } else if (character === ',') {
      record.push(field.trim())
      field = ''
      closedQuote = false
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index += 1
      pushRecord()
    } else if (closedQuote && character.trim() !== '') {
      throw new Error('CSV has unexpected text after a quoted field.')
    } else if (!closedQuote) {
      field += character
    }
  }

  if (quoted) throw new Error('CSV contains an unterminated quoted field.')
  if (field.length > 0 || record.length > 0) pushRecord()
  return records
}

export function parseExpertReviewCsv(source: string): ExpertReviewRow[] {
  const records = parseCsvRecords(source.replace(/^\uFEFF/, ''))
  const [headers, ...data] = records
  if (!headers || headers.length !== EXPECTED_HEADERS.length || headers.some((header, index) => header !== EXPECTED_HEADERS[index])) {
    throw new Error(`Expected CSV columns: ${EXPECTED_HEADERS.join(', ')}.`)
  }

  return data.map((record, index) => {
    if (record.length !== EXPECTED_HEADERS.length) {
      throw new Error(`CSV row ${index + 2} must contain exactly ${EXPECTED_HEADERS.length} columns.`)
    }
    const itemId = Number(record[0])
    if (!Number.isInteger(itemId) || itemId < 1 || itemId > 65) {
      throw new Error(`CSV row ${index + 2} has an invalid item number.`)
    }
    const parseLabel = (value: string, column: string): 0 | 1 | null => {
      if (value === '') return null
      if (value === '0' || value === '1') return Number(value) as 0 | 1
      throw new Error(`CSV row ${index + 2} ${column} must be 0, 1, or blank.`)
    }
    return {
      itemId,
      sentenceNumber: record[1],
      checkItem: record[2],
      example: record[3],
      reading1: parseLabel(record[4], 'R1'),
      reading2: parseLabel(record[5], 'R2'),
    }
  })
}

export function parseExpertReviewFile(file: File): Promise<ExpertReviewRow[]> {
  if (file.size > MAX_EXPERT_CSV_BYTES) {
    return Promise.reject(new Error('The reviewed CSV must be no larger than 2 MiB.'))
  }
  return file.text().then(parseExpertReviewCsv)
}

function statsFor(rows: ExpertReviewRow[], reading: 1 | 2): ExpertReviewStats {
  const labels = rows.map(row => reading === 1 ? row.reading1 : row.reading2)
  return {
    rowCount: rows.length,
    correct: labels.filter(label => label === 1).length,
    errors: labels.filter(label => label === 0).length,
    unreviewed: labels.filter(label => label === null).length,
  }
}

function compareReading(
  itemRows: ExpertReviewRow[],
  expert: ExpertReviewStats,
  engine: components['schemas']['ResultItemEvidenceSummary'] | undefined,
  checklist: components['schemas']['ReportChecklistResult'][] | undefined,
  reading: 1 | 2,
): ReadingComparison {
  if (expert.correct + expert.errors === 0) return { expert, engine, occurrences: [], status: 'not-reviewed' }
  if (!checklist) return { expert, engine, occurrences: [], status: 'unavailable' }

  const saved = checklist.filter(example => example.reading_number === reading)
  if (saved.length === 0) return { expert, engine, occurrences: [], status: 'unavailable' }
  const duplicates = duplicateReviewerKeys(itemRows)
  const candidates = itemRows.map(row => saved.filter(example => checklistExampleMatches(row, example)))
  const candidateUseCount = new Map<string, number>()
  for (const matches of candidates) {
    if (matches.length === 1) {
      const key = matches[0].example_id
      candidateUseCount.set(key, (candidateUseCount.get(key) ?? 0) + 1)
    }
  }
  const occurrences = itemRows.map((row, index): OccurrenceComparison => {
    const label = reading === 1 ? row.reading1 : row.reading2
    const matches = candidates[index]
    if (label === null) return { row, expertLabel: label, engine: matches.length === 1 ? matches[0] : undefined, status: 'not-reviewed' }
    if (duplicates.has(reviewerKey(row))) return { row, expertLabel: label, engine: undefined, status: 'ambiguous-key' }
    if (matches.length !== 1 || (candidateUseCount.get(matches[0]?.example_id ?? '') ?? 0) > 1) {
      return { row, expertLabel: label, engine: undefined, status: matches.length ? 'ambiguous-mapping' : 'unavailable' }
    }
    const example = matches[0]
    if (example.status === 'UNRESOLVED') return { row, expertLabel: label, engine: example, status: 'engine-uncertain' }
    if (example.status === 'NOT_APPLICABLE') return { row, expertLabel: label, engine: example, status: 'not-applicable' }
    const matchesLabel = (label === 1) === (example.status === 'CORRECT')
    return { row, expertLabel: label, engine: example, status: matchesLabel ? 'match' : 'different' }
  })

  const reviewed = occurrences.filter(occurrence => occurrence.status !== 'not-reviewed')
  const status: ReadingComparison['status'] = occurrences.some(occurrence => occurrence.status === 'ambiguous-key' || occurrence.status === 'ambiguous-mapping')
    ? 'ambiguous-key'
    : occurrences.some(occurrence => occurrence.status === 'unavailable') || expert.unreviewed > 0 || saved.length !== itemRows.length
      ? 'coverage-differs'
      : occurrences.some(occurrence => occurrence.status === 'engine-uncertain')
        ? 'engine-uncertain'
        : occurrences.some(occurrence => occurrence.status === 'not-applicable')
          ? 'not-applicable'
        : reviewed.some(occurrence => occurrence.status === 'different')
          ? 'occurrences-differ'
          : 'occurrences-match'
  return { expert, engine, occurrences, status }
}

function reviewerKey(row: ExpertReviewRow): string {
  return `${row.itemId}:${row.sentenceNumber.trim().toLocaleLowerCase()}:${normalizedExample(row.example)}`
}

function duplicateReviewerKeys(rows: ExpertReviewRow[]): Set<string> {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(reviewerKey(row), (counts.get(reviewerKey(row)) ?? 0) + 1)
  return new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key))
}

function normalizedExample(value: string): string {
  return value
    .replace(/\/[^/]*\//g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function checklistExampleMatches(
  row: ExpertReviewRow,
  example: components['schemas']['ReportChecklistResult'],
): boolean {
  if (row.sentenceNumber.trim().toLocaleLowerCase() === 'all') {
    return example.scope === 'WHOLE_READING'
  }
  const lineNumber = Number(row.sentenceNumber)
  if (!Number.isInteger(lineNumber) || example.human_line_number !== lineNumber) return false
  const reviewerWords = new Set(normalizedExample(row.example).split(' ').filter(Boolean))
  const exampleWords = normalizedExample(example.source_text).split(' ').filter(Boolean)
  return exampleWords.length > 0 && exampleWords.every(word => reviewerWords.has(word))
}

export function buildItemComparisons(
  rows: ExpertReviewRow[],
  reportItems: components['schemas']['ReportItem'][],
  engineSummaries: components['schemas']['ResultItemEvidenceSummary'][],
): ItemComparison[] {
  const expertByItem = new Map<number, ExpertReviewRow[]>()
  for (const row of rows) {
    const itemRows = expertByItem.get(row.itemId) ?? []
    itemRows.push(row)
    expertByItem.set(row.itemId, itemRows)
  }
  const reportByItem = new Map(reportItems.map(item => [item.item_id, item]))
  const engineByReading = new Map(engineSummaries.map(summary => [`${summary.item_id}:${summary.reading_index}`, summary]))

  return [...expertByItem.entries()]
    .filter(([, itemRows]) => itemRows.some(row => row.reading1 !== null || row.reading2 !== null))
    .sort(([left], [right]) => left - right)
    .map(([itemId, itemRows]) => {
      const engineFor = (reading: 1 | 2) => engineByReading.get(`${itemId}:${reading}`)
      const reportItem = reportByItem.get(itemId)
      const checklist = reportItem?.checklist_examples
      return {
        itemId,
        itemLabel: itemRows.find(row => row.checkItem)?.checkItem ?? '',
        reportItem,
        reading1: compareReading(itemRows, statsFor(itemRows, 1), engineFor(1), checklist, 1),
        reading2: compareReading(itemRows, statsFor(itemRows, 2), engineFor(2), checklist, 2),
      }
    })
}

export function comparisonStatusLabel(status: ReadingComparison['status']): string {
  switch (status) {
    case 'not-reviewed': return 'No expert labels'
    case 'unavailable': return 'Occurrence identities unavailable'
    case 'coverage-differs': return 'Coverage differs'
    case 'engine-uncertain': return 'Engine has uncertain examples'
    case 'not-applicable': return 'Not applicable'
    case 'ambiguous-key': return 'Ambiguous occurrence key'
    case 'occurrences-match': return 'Occurrences match'
    case 'occurrences-differ': return 'Occurrence differences'
  }
}
