import { describe, expect, test } from 'bun:test'
import type { components } from '../src/api-schema'
import { buildItemComparisons, comparisonStatusLabel, parseExpertReviewCsv } from '../src/admin/expert-report-comparison'

const headers = 'Item,Sentence #,Phonological / check item,Example,R1,R2'

function checklistExample(exampleId: string, line: number, sourceText: string, status: 'CORRECT' | 'ERROR' | 'UNRESOLVED' = 'CORRECT'): components['schemas']['ReportChecklistResult'] {
  return {
    example_id: exampleId,
    reading_number: 1,
    human_line_number: line,
    source_text: sourceText,
    scope: 'OCCURRENCE',
    status,
    target_occurrence_ids: [`example:${exampleId}`],
  }
}

function reportItem(itemId: number, checklistExamples?: components['schemas']['ReportChecklistResult'][]): components['schemas']['ReportItem'] {
  return { item_id: itemId, status: 'SCORED', band: 'Needs Improvement', checklist_examples: checklistExamples }
}

function engineSummary(itemId: number, readingIndex: number, overrides: Partial<components['schemas']['ResultItemEvidenceSummary']> = {}): components['schemas']['ResultItemEvidenceSummary'] {
  return {
    item_id: itemId,
    item_label: `Item ${itemId}`,
    reading_index: readingIndex,
    details_available: true,
    expected_examples: 2,
    correct_examples: 1,
    error_examples: 1,
    uncertain_examples: 0,
    uncertainty_affects_band: false,
    ...overrides,
  }
}

describe('expert report comparison', () => {
  test('parses the calibration CSV format, including BOM, quoted commas, and blank labels', () => {
    const rows = parseExpertReviewCsv(`\uFEFF${headers}\r\n64,1,Sentence stress,"WHEN my COU-sin, she CALLED",1,0\r\n48,2,Whole reading,All,,\r\n`)
    expect(rows).toEqual([
      { itemId: 64, sentenceNumber: '1', checkItem: 'Sentence stress', example: 'WHEN my COU-sin, she CALLED', reading1: 1, reading2: 0 },
      { itemId: 48, sentenceNumber: '2', checkItem: 'Whole reading', example: 'All', reading1: null, reading2: null },
    ])
  })

  test('rejects unsupported headers and non-binary reviewer values', () => {
    expect(() => parseExpertReviewCsv('Item,Sentence,Check,Example,R1,R2\n')).toThrow('Expected CSV columns')
    expect(() => parseExpertReviewCsv(`${headers}\n64,1,Stress,example,2,1\n`)).toThrow('R1 must be 0, 1, or blank')
    expect(() => parseExpertReviewCsv(`${headers}\n64,1,Stress,"unterminated,1,0\n`)).toThrow('unterminated quoted field')
  })

  test('compares each example by item, workbook line, and example text', () => {
    const rows = parseExpertReviewCsv(`${headers}\n1,1,Check,first,1,1\n1,2,Check,second,0,1\n2,1,Check,third,1,\n`)
    const comparisons = buildItemComparisons(rows, [reportItem(1, [
      checklistExample('first', 1, 'first', 'ERROR'),
      checklistExample('second', 2, 'second', 'CORRECT'),
    ]), reportItem(2, [checklistExample('third', 1, 'third'), checklistExample('fourth', 2, 'fourth')])], [
      engineSummary(1, 1),
      engineSummary(1, 2, { correct_examples: 1, error_examples: 1, uncertain_examples: 0 }),
      engineSummary(2, 1, { expected_examples: 2, correct_examples: 1, error_examples: 0 }),
    ])

    expect(comparisons[0].reportItem?.band).toBe('Needs Improvement')
    expect(comparisons[0].reading1.status).toBe('occurrences-differ')
    expect(comparisons[0].reading1.occurrences.map(row => row.status)).toEqual(['different', 'different'])
    expect(comparisons[0].reading2.status).toBe('unavailable')
    expect(comparisons[1].reading1.status).toBe('coverage-differs')
    expect(comparisons[1].reading2.status).toBe('not-reviewed')
    expect(comparisonStatusLabel('occurrences-match')).toBe('Occurrences match')
  })

  test('matching aggregate totals cannot hide swapped occurrence outcomes', () => {
    const rows = parseExpertReviewCsv(`${headers}\n1,1,Check,first,1,\n1,2,Check,second,0,\n`)
    const comparison = buildItemComparisons(rows, [reportItem(1, [
      checklistExample('first', 1, 'first', 'ERROR'),
      checklistExample('second', 2, 'second', 'CORRECT'),
    ])], [engineSummary(1, 1)])[0]
    expect(comparison.reading1.expert.correct).toBe(1)
    expect(comparison.reading1.engine?.correct_examples).toBe(1)
    expect(comparison.reading1.status).toBe('occurrences-differ')
  })

  test('ambiguous duplicate reviewer keys never imply agreement', () => {
    const rows = parseExpertReviewCsv(`${headers}\n1,18,Check,did,1,\n1,18,Check,did,0,\n`)
    const comparison = buildItemComparisons(rows, [reportItem(1, [checklistExample('did', 18, 'did', 'CORRECT')])], [engineSummary(1, 1)])[0]
    expect(comparison.reading1.status).toBe('ambiguous-key')
    expect(comparison.reading1.occurrences.map(row => row.status)).toEqual(['ambiguous-key', 'ambiguous-key'])
  })

  test('unresolved snapshot examples remain uncertain for the same reviewer occurrence', () => {
    const rows = parseExpertReviewCsv(`${headers}\n1,1,Check,first,0,\n`)
    const comparison = buildItemComparisons(rows, [reportItem(1, [checklistExample('first', 1, 'first', 'UNRESOLVED')])], [engineSummary(1, 1, { uncertain_examples: 1 })])[0]
    expect(comparison.reading1.status).toBe('engine-uncertain')
    expect(comparison.reading1.occurrences[0].engine?.target_occurrence_ids).toEqual(['example:first'])
  })
})
