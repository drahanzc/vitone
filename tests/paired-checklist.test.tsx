import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { PairedChecklistSummary, ResultEvidenceSummary } from '../src/admin/AssessmentResultDetails'
import { mergeResultDetailsPage } from '../src/admin/result-details-utils'
import type { AssessmentResultDetails } from '../src/admin/admin-api'
import { ReportItemCard } from '../src/screens/ReportPage'
import type { PairedChecklist, PairedChecklistExample } from '../src/paired-checklist'
import type { ReportItem } from '../src/student-api'

function example(overrides: Partial<PairedChecklistExample> = {}): PairedChecklistExample {
  return {
    item_id: 1,
    example_id: 'vowel:does:first',
    human_line_number: 7,
    source_text: 'does',
    scope: 'OCCURRENCE',
    status: 'CORRECT',
    readings: [
      { reading_number: 1, engine: { status: 'UNRESOLVED', reason: 'missing_finding', unsupported: false },
        effective: { status: 'UNRESOLVED', reason: 'missing_finding', unsupported: false },
        target_occurrence_ids: ['word-does-r1'], targets: [] },
      { reading_number: 2, engine: { status: 'CORRECT', reason: null, unsupported: false },
        effective: { status: 'CORRECT', reason: null, unsupported: false }, target_occurrence_ids: ['word-does-r2'], targets: [] },
    ],
    ...overrides,
  }
}

function checklist(): PairedChecklist {
  const unresolved = example({ example_id: 'vowel:was:first', source_text: 'was', status: 'UNRESOLVED', readings: [
    { reading_number: 1, engine: { status: 'UNRESOLVED', reason: 'missing_finding', unsupported: false },
      effective: { status: 'UNRESOLVED', reason: 'missing_finding', unsupported: false }, target_occurrence_ids: ['word-was-r1'], targets: [] },
    { reading_number: 2, engine: { status: 'ERROR', reason: null, unsupported: false },
      effective: { status: 'UNRESOLVED', reason: 'ambiguous_alignment', unsupported: false }, target_occurrence_ids: ['word-was-r2'], targets: [] },
  ] })
  return {
    items: [{ item_id: 1, examples: [example(), unresolved] }],
    recordings: [
      { reading_number: 1, engine_unresolved_examples: 5, remaining_unresolved_examples: 3, engine_affected_items: 2,
        remaining_affected_items: 1, unsupported_examples: 1, unsupported_items: 1, not_applicable_examples: 2, not_applicable_items: 1 },
      { reading_number: 2, engine_unresolved_examples: 4, remaining_unresolved_examples: 1, engine_affected_items: 3,
        remaining_affected_items: 1, unsupported_examples: 0, unsupported_items: 0, not_applicable_examples: 1, not_applicable_items: 1 },
    ],
  }
}

describe('paired checklist presentation', () => {
  test('student report counts each combined example once and does not label a recovered pair unresolved', () => {
    const combined = checklist().items[0]!
    const item = {
      item_id: 1,
      item_status: undefined,
      status: 'UNSCORED',
      band: null,
      unscored_reason: 'EVIDENCE_INCOMPLETE',
      evidence_coverage: { expected: 4, applicable: 4, correct: 1, error: 1, unresolved: 2, not_applicable: 0, coverage: 0.5 },
      checklist_examples: [{ example_id: 'vowel:does:first', reading_number: 1, human_line_number: 7, source_text: 'does',
        scope: 'OCCURRENCE', status: 'UNRESOLVED', target_occurrence_ids: ['word-does-r1'], reason: 'missing_finding' }],
      blocking_targets: [{ reading_number: 1, target_occurrence_id: 'word-does-r1', outcome: 'UNRESOLVED', reason: 'missing_finding', word_ids: [] }],
    } as unknown as ReportItem
    const html = renderToStaticMarkup(<ReportItemCard item={item} pairedItem={combined} pairedChecklistAvailable />)

    expect(html).toContain('1 of 2 applicable examples resolved · 1 correct · 0 errors · 1 unresolved')
    expect(html).toContain('vowel:does:first')
    expect(html).toContain('Correct')
    expect(html).toContain('Reading 1: engine unresolved · effective unresolved')
    expect(html).not.toContain('0 of 4 applicable examples resolved')
    expect(html).not.toContain('word-does-r1')
  })

  test('admin separates combined result from recording counts and shows target provenance and reasons', () => {
    const data = checklist()
    data.items[0]!.examples[0]!.readings[0]!.targets = [{
      target_occurrence_id: 'word-does-r1',
      engine_outcome: 'MISSING',
      effective_outcome: 'CORRECT',
      engine_reason: 'missing_finding',
      effective_reason: null,
      accepted_provenance: [{ source: 'EXPERT_REVIEW', artifact_sha256: null, review_id: 'review-123' }],
    }]
    const html = renderToStaticMarkup(<PairedChecklistSummary checklist={data} readingIndex={1} />)

    expect(html).toContain('Combined assessment')
    expect(html).toContain('Combined outcome')
    expect(html).toContain('Correct')
    expect(html).toContain('Engine reason: missing_finding')
    expect(html).toContain('word-does-r1')
    expect(html).toContain('Expert review')
    expect(html).toContain('review-123')
    expect(html).toContain('Engine unresolved examples')
    expect(html).toContain('Remaining unresolved examples')
    expect(html).toContain('Engine affected items')
    expect(html).toContain('<td>5</td><td>3</td><td>2</td><td>1</td>')
    expect(html).not.toContain('Reading 2</strong>')
    expect(html).not.toContain('ambiguous_alignment')
  })

  test('whole-reading checks keep their own score and have no combined occurrence outcome', () => {
    const whole = example({
      example_id: 'reading:ending-count',
      source_text: 'whole reading',
      scope: 'WHOLE_READING',
      status: null,
    })
    const html = renderToStaticMarkup(<PairedChecklistSummary checklist={{ items: [{ item_id: 55, examples: [whole] }], recordings: [] }} />)
    const card = renderToStaticMarkup(<ReportItemCard item={{ item_id: 55, status: 'SCORED', band: 'Good',
      evidence_coverage: { expected: 2, applicable: 2, correct: 2, error: 0, unresolved: 0, not_applicable: 0 } } as ReportItem}
      pairedItem={{ item_id: 55, examples: [whole] }} pairedChecklistAvailable />)

    expect(html).toContain('Not paired · whole-reading score')
    expect(html).toContain('Whole-reading check')
    expect(card).toContain('Whole-reading result')
    expect(card).toContain('Whole-reading checks are scored with their own reading-level rule')
    expect(card).not.toContain('Combined checklist coverage')
    expect(card).not.toContain('2 of 2 applicable examples')
  })

  test('legacy snapshots keep their saved per-reading coverage display', () => {
    const html = renderToStaticMarkup(<ReportItemCard item={{ item_id: 1, status: 'UNSCORED', band: null,
      evidence_coverage: { expected: 4, applicable: 3, correct: 1, error: 1, unresolved: 1, not_applicable: 1, coverage: 2 / 3 } } as ReportItem} />)
    expect(html).toContain('2 of 3 applicable examples resolved')
    expect(html).not.toContain('Combined checklist coverage')
  })

  test('keeps first-page paired outcomes when more diagnostic pages load', () => {
    const first: AssessmentResultDetails = {
      assessment_id: 'assessment-id', report_generated_at: '2026-11-24T00:00:00Z',
      non_perfect_items: [], readings: [], errors: [], uncertainties: [], item_summaries: [], next_cursor: 'next',
      paired_checklist: checklist(),
    }
    const later: AssessmentResultDetails = { ...first, paired_checklist: undefined, next_cursor: null }

    expect(mergeResultDetailsPage(first, later).paired_checklist).toEqual(first.paired_checklist)
  })

  test('does not relabel the old per-recording sum as a combined score when paired results exist', () => {
    const summary = (readingIndex: number, correct: number, uncertain: number) => ({
      reading_index: readingIndex,
      item_id: 49,
      item_label: 'Stress in multisyllable words',
      band: 'Good' as const,
      details_available: true,
      expected_examples: 8,
      applicable_examples: 8,
      correct_examples: correct,
      error_examples: 0,
      checklist_examples: [],
      uncertain_examples: uncertain,
      unresolved_examples: uncertain,
      uncertainty_affects_band: uncertain > 0,
    })
    const html = renderToStaticMarkup(<ResultEvidenceSummary
      items={[{ item_id: 49, item_label: 'Stress in multisyllable words', band: 'Good' }]}
      summaries={[summary(1, 6, 2), summary(2, 7, 1)]}
      requiredReadingIndices={[1, 2]}
      pairedChecklistPresent
    />)

    expect(html).toContain('Per-recording score detail')
    expect(html).toContain('Review the Combined assessment section for the once-per-example cross-recording result.')
    expect(html).not.toContain('13 / 16 applicable examples')
  })
})
