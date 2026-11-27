import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { RecoveryDecisions, RecoveryPreflightCheck, RecoveryProgress, ResultEvidenceSummary, ResultFindingsTable } from '../src/admin/AssessmentResultDetails'
import { mergeResultDetailsPage } from '../src/admin/result-details-utils'
import type { AssessmentResultDetails, CenterSession, RecoveryPreflightReport } from '../src/admin/admin-api'
import type { RecoveryProgressEntry, ResultDetailsWithRecoveryProgress } from '../src/admin/result-details-utils'

type Summary = AssessmentResultDetails['item_summaries'][number]
type RecoveryDecision = NonNullable<AssessmentResultDetails['recovery_decisions']>[number]
const audioSession: CenterSession = { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600_000 }
type ScoreSummary = Summary & { whole_reading_score?: { kind: 'INCIDENCE' | 'PERCENTAGE'; correct: number | null; total: number | null; errors: number | null } | null }
type TargetSummary = Summary & { target_details?: { target_occurrence_id: string; example: string | null; location: string | null; context: string | null; expected: string | null }[] | null }
function summary(reading: number, correct: number, uncertain: number): Summary {
  return { reading_index: reading, item_id: 49, item_label: 'Stress in multisyllable words', band: 'Good',
    details_available: true, expected_examples: 8, correct_examples: correct, error_examples: 0,
    uncertain_examples: uncertain, uncertainty_affects_band: uncertain > 0 }
}
function detail(reading: number, id = 'example:julia:1'): AssessmentResultDetails['errors'][number] {
  return { reading_index: reading, item_id: 49, item_label: 'Stress in multisyllable words', target_occurrence_id: id,
    example: 'Julia', location: 'Reference sentence 1, word 4 (passage word 4)',
    context: 'When my cousin Julia moved to the city last month, she called me on Sunday evening.', expected: 'Syllable 1', observed: null,
    reason_code: 'phrase_final_prominence_confounded', reason: 'Phrase-final pitch may reflect intonation, not misplaced stress.', scored_in_report: true }
}
function page(): ResultDetailsWithRecoveryProgress {
  return { assessment_id: 'student-id', report_generated_at: '2026-11-08T00:00:00Z',
    non_perfect_items: [{ item_id: 49, item_label: 'Stress in multisyllable words', band: 'Good' }],
    readings: [{ reading_index: 1, details_available: true }, { reading_index: 2, details_available: true }],
    errors: [], uncertainties: [{ ...detail(1), outcome: 'AMBIGUOUS' }],
    item_summaries: [summary(1, 6, 2), summary(2, 7, 1)], next_cursor: null }
}

describe('result evidence explanations', () => {
  test('explains Good without inventing pronunciation errors or changing the band', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={page().item_summaries} />)
    expect(html).toContain('Good')
    expect(html).toContain('13 / 16')
    expect(html).toContain('No confirmed pronunciation errors, but some examples could not be confirmed')
    expect(html).toContain('not confirmed pronunciation errors')
    expect(html).toContain('Saved band (all readings)')
  })

  test('a reading filter changes counts, not the saved all-readings band', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={page().item_summaries} readingIndex={2} />)
    expect(html).toContain('7 / 8')
    expect(html).not.toContain('13 / 16')
    expect(html).toContain('Good')
    expect(html).toContain('saved bands are unchanged')
  })

  test('missing historical evidence does not imply zero errors or incorrect examples', () => {
    const rows = page().item_summaries
    rows[1] = { ...rows[1]!, details_available: false, correct_examples: 0, uncertain_examples: 8 }
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={rows} />)
    expect(html).toContain('Coverage unavailable')
    expect(html).toContain('counts cannot explain the saved band reliably')
    expect(html).not.toContain('6 / 16')
    expect(html).not.toContain('No confirmed pronunciation errors, but')
  })

  test('legacy counted-as-correct stays correct over expected examples', () => {
    const legacy = { ...summary(1, 5, 1), expected_examples: 8, error_examples: 2 }
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[legacy]} />)
    expect(html).toContain('Counted as correct')
    expect(html).toContain('5 / 8')
    expect(html).not.toContain('7 / 8')
  })

  test('lists every below-Perfect band, including errors without uncertainty and incidence checks', () => {
    const items: AssessmentResultDetails['non_perfect_items'] = [
      { item_id: 55, item_label: 'Glottal stops', band: 'Unclear' },
      ...page().non_perfect_items,
      { item_id: 1, item_label: 'Vowel check', band: 'Needs Improvement' },
    ]
    const errorOnly = { ...summary(1, 6, 0), item_id: 1, error_examples: 2 }
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={items} summaries={[...page().item_summaries, errorOnly]} />)
    expect(html).toContain('Results and findings (3)')
    expect(html).toContain('Needs Improvement')
    expect(html).toContain('Unclear')
    expect(html).toContain('Good')
    expect(html).toContain('Confirmed pronunciation errors were detected')
    expect(html).toContain('55. Glottal stops')
    expect(html).toContain('No percentage-example summary is available')
    expect(html.indexOf('1. Vowel check')).toBeLessThan(html.indexOf('49. Stress'))
    expect(html.indexOf('49. Stress')).toBeLessThan(html.indexOf('55. Glottal stops'))
  })

  test('Perfect and unscored summaries are excluded even if they contain uncertainty', () => {
    const rows = [{ ...summary(1, 8, 0), band: 'Perfect' as const, item_label: 'Perfect check' },
      { ...summary(1, 0, 8), item_id: 47, band: null, item_label: 'Unscored check' }]
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={[]} summaries={rows} />)
    expect(html).toContain('No scored items below Perfect or findings.')
    expect(html).not.toContain('Perfect check')
    expect(html).not.toContain('Unscored check')
  })

  test('a clean selected reading does not hide a below-Perfect saved band', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={page().non_perfect_items}
      summaries={[summary(2, 8, 0)]} readingIndex={2} />)
    expect(html).toContain('Results and findings (1)')
    expect(html).toContain('Good')
    expect(html).toContain('8 / 8')
    expect(html).toContain('All selected examples were counted as correct')
  })

  test('a saved check remains visible without selected-reading summary data', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={page().non_perfect_items} summaries={[]} readingIndex={2} />)
    expect(html).toContain('49. Stress')
    expect(html).toContain('Good')
    expect(html).toContain('Coverage unavailable')
    expect(html).not.toContain('0 / 0')
  })

  test('older servers receive an explicitly partial fallback, not a complete-list claim', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[summary(1, 6, 0)]} />)
    expect(html).toContain('49. Stress')
    expect(html).toContain('list may be incomplete')
    expect(html).not.toContain('No scored items below Perfect or findings.')
  })

  test('below-Perfect checks list loaded error words and exact positions, never uncertain words as errors', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={page().non_perfect_items} summaries={page().item_summaries}
      errors={[{ ...detail(1), example: 'honestly' }, { ...detail(2), example: 'energy' }]} readingIndex={1} hasMoreFindings />)
    expect(html).toContain('Error words / positions')
    expect(html).toContain('honestly')
    expect(html).toContain('Reading 1 · Position: Reference sentence 1, word 4 (passage word 4)')
    expect(html).not.toContain('energy')
    expect(html).toContain('loaded findings only')
  })

  test('new checklist snapshots show withheld bands and per-example blockers', () => {
    const incomplete: Summary = {
      ...summary(1, 1, 1),
      band: null,
      item_id: 1,
      item_label: 'Short vowel',
      item_status: 'UNSCORED',
      unscored_reason: 'EVIDENCE_INCOMPLETE',
      applicable_examples: 2,
      not_applicable_examples: 1,
      unresolved_examples: 1,
      coverage: 0.5,
      checklist_examples: [{
        example_id: 'first-did',
        reading_number: 1,
        human_line_number: 18,
        source_text: 'did',
        scope: 'OCCURRENCE',
        status: 'UNRESOLVED',
        target_occurrence_ids: ['word-192'],
        reason: 'missing_finding',
      }],
    }
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[incomplete]} />)
    expect(html).toContain('Insufficient evidence')
    expect(html).toContain('1 of 2 applicable resolved')
    expect(html).toContain('Band withheld')
    expect(html).toContain('1 correct · 0 confirmed errors · 1 unresolved')
    expect(html).toContain('Example first-did · Reading 1 · workbook line 18 · Occurrence scope · <span class="admin-evidence-status admin-evidence-unresolved">Unresolved</span>')
    expect(html).toContain('<strong>Target evidence</strong>')
    expect(html).toContain('word-192')
  })

  test('explains word alignment blockers in both readings without loading detector finding pages', () => {
    const blockedReading = (reading: number, word: string, explanation?: string, includeAzureResponses = true): Summary => {
      const targetId = `example:target-${reading}:1`
      return {
        ...summary(reading, 3, 1),
        item_id: 1,
        item_status: 'UNSCORED',
        unscored_reason: 'EVIDENCE_INCOMPLETE',
        band: null,
        expected_examples: 4,
        applicable_examples: 4,
        unresolved_examples: 1,
        checklist_examples: [{
          example_id: `target-${reading}`,
          reading_number: reading,
          human_line_number: reading === 1 ? 18 : 2,
          source_text: word,
          scope: 'OCCURRENCE',
          status: 'UNRESOLVED',
          target_occurrence_ids: [targetId],
          reason: 'target_word_alignment_ambiguous',
        }],
        target_details: [{
          target_occurrence_id: targetId,
          example: word,
          location: null,
          context: null,
          expected: 'ɪ',
          alignment_explanation: explanation,
          ...(includeAzureResponses ? { azure_word_responses: [{
            observed_word_index: reading === 2 ? 24 : 193,
            alignment_status: 'AMBIGUOUS',
            response: reading === 1
              ? { Word: 'the', Offset: 1_031_500_000, Duration: 1_900_000, Phonemes: [{ Phoneme: 'ð' }] }
              : { Word: 'julia', Offset: 115_300_000, Duration: 4_300_000, Phonemes: [{ Phoneme: 'dʒ' }] },
          }] } : {}),
        }],
      }
    }
    const first = blockedReading(1, 'Did', 'Azure returned “the” near where the passage expects “Did”.')
    const second = blockedReading(2, 'little', 'Azure returned “julia” near where the passage expects “little”. The saved alignment also lists “julia” as a possible match for passage word “a”.')
    const firstFinding = {
      ...detail(1, 'example:target-1:1'),
      item_id: 1,
      example: 'Did',
      expected: 'ɪ',
      reason_code: 'target_word_alignment_ambiguous',
      reason: 'The reference word could not be matched unambiguously to the recording.',
      outcome: 'AMBIGUOUS' as const,
    }
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[first, second]}
      uncertainties={[firstFinding]} requiredReadingIndices={[1, 2]} hasMoreFindings />)

    expect(html).toContain('Azure returned “the” near where the passage expects “Did”.')
    expect(html).toContain('Azure returned “julia” near where the passage expects “little”.')
    expect(html).toContain('The saved alignment also lists “julia” as a possible match for passage word “a”.')
    expect(html).toContain('Azure raw word response · Possible match “the” · 103.15–103.34 s into the reading')
    expect(html).toContain('Azure raw word response · Possible match “julia” · 11.53–11.96 s into the reading')
    expect(html).not.toContain('Phonemes')
    expect(html).not.toContain('1031500000')
    expect(html).toContain('6 of 8 applicable examples were resolved across the required readings.')
    expect(html).toContain('6 correct · 0 confirmed errors · 2 unresolved')
    expect(html).toContain('A band requires a confirmed result for every applicable example.')
    expect(html).not.toContain('target word alignment ambiguous')
    expect(html).not.toContain(firstFinding.reason)
    expect(html).not.toContain('Observed: Not recorded')

    const oldServer = renderToStaticMarkup(<ResultEvidenceSummary summaries={[blockedReading(2, 'little', undefined, false)]} readingIndex={2} />)
    expect(oldServer).toContain('The app could not link this passage word to a specific word in Azure’s transcript.')
    expect(oldServer).not.toContain('Azure raw word response')
  })

  test('shows matched-word timing and rejects malformed Azure timing values', () => {
    const responseSummary: Summary = {
      ...summary(1, 0, 1),
      item_id: 1,
      checklist_examples: [{ example_id: 'matched', reading_number: 1, human_line_number: 1, source_text: 'city',
        scope: 'OCCURRENCE', status: 'UNRESOLVED', target_occurrence_ids: ['matched', 'fallback', 'unsafe', 'missing'], reason: null }],
      target_details: [
        { target_occurrence_id: 'matched', example: 'city', location: null, context: null, expected: null,
          azure_word_responses: [{ observed_word_index: 1, alignment_status: 'MATCHED',
            response: { Word: 'city', Offset: 20_000_000, Duration: 500_000 } }] },
        { target_occurrence_id: 'fallback', example: 'the', location: null, context: null, expected: null,
          azure_word_responses: [{ observed_word_index: 2, alignment_status: 'SUBSTITUTED',
            response: { Label: 'the', Offset: 103_200_000, Duration: 1_900_000 } }] },
        { target_occurrence_id: 'unsafe', example: 'late', location: null, context: null, expected: null,
          azure_word_responses: [{ observed_word_index: 3, alignment_status: 'AMBIGUOUS',
            response: { Grapheme: 'late', Offset: Number.MAX_SAFE_INTEGER + 1, Duration: 1_000_000 } }] },
        { target_occurrence_id: 'missing', example: 'other', location: null, context: null, expected: null,
          azure_word_responses: [{ observed_word_index: 4, alignment_status: 'AMBIGUOUS', response: { Word: 'other', Duration: -1 } }] },
      ],
    }
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[responseSummary]} />)

    expect(html).toContain('Possible match “the” · 10.32–10.51 s into the reading')
    expect(html).toContain('Matched word “city” · 2.00–2.05 s into the reading')
    expect(html).toContain('Possible match “late”')
    expect(html).toContain('Possible match “other”')
    expect(html).not.toContain('9007199254740992')
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('Infinity')
    expect(html).not.toContain('<pre>')
  })

  test('expandable checklist evidence includes Perfect checks, every status, scope, and nested targets', () => {
    const perfect: Summary = {
      ...summary(1, 1, 0),
      item_id: 2,
      item_label: 'Perfect vowel check',
      band: 'Perfect',
      expected_examples: 2,
      correct_examples: 1,
      applicable_examples: 1,
      not_applicable_examples: 1,
      unresolved_examples: 0,
      coverage: 1,
      checklist_examples: [
        { example_id: 'whole-reading', reading_number: 1, human_line_number: 12, source_text: 'Everyone enjoyed the afternoon.',
          scope: 'WHOLE_READING', status: 'CORRECT', target_occurrence_ids: ['whole-target-1', 'whole-target-2'], reason: null },
        { example_id: 'not-applicable', reading_number: 1, human_line_number: null, source_text: 'not in this passage',
          scope: 'OCCURRENCE', status: 'NOT_APPLICABLE', target_occurrence_ids: [], reason: null },
      ],
    }
    const needsEvidence: Summary = {
      ...summary(1, 0, 1),
      item_id: 3,
      item_label: 'Checklist vowel check',
      band: 'Needs Improvement',
      expected_examples: 2,
      error_examples: 1,
      applicable_examples: 2,
      not_applicable_examples: 0,
      unresolved_examples: 1,
      coverage: 0.5,
      checklist_examples: [
        { example_id: 'error-example', reading_number: 1, human_line_number: 14, source_text: 'ship',
          scope: 'GROUPED', status: 'ERROR', target_occurrence_ids: ['error-target'], reason: null },
        { example_id: 'unresolved-example', reading_number: 1, human_line_number: 15, source_text: 'sheep',
          scope: 'OCCURRENCE', status: 'UNRESOLVED', target_occurrence_ids: ['unresolved-target'], reason: 'missing_finding' },
      ],
    }
    const otherReading = { ...perfect, reading_index: 2, checklist_examples: perfect.checklist_examples?.map(example => ({ ...example, reading_number: 2 })) }
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={[]} summaries={[perfect, needsEvidence, otherReading]} requiredReadingIndices={[1, 2]} />)

    expect(html).toContain('Reading 1</th>')
    expect(html).toContain('Reading 2</th>')
    expect(html).toContain('aria-pressed="false">Show Perfect checks (1)</button>')
    expect(html).toContain('<tr hidden=""><th scope="row"><strong>2. Perfect vowel check</strong>')
    expect(html).toContain('<tr><th scope="row"><strong>3. Checklist vowel check</strong>')
    expect(html).toContain('Saved band (all readings)')
    expect(html).toContain('2 / 2 applicable examples = 100%.')
    expect(html).toContain('Saved band')
    expect(html).toContain('Example whole-reading · Reading 1 · workbook line 12 · Whole-reading scope · <span class="admin-evidence-status admin-evidence-correct">Correct</span>')
    expect(html).toContain('not in this passage')
    expect(html).toContain('Not applicable')
    expect(html).toContain('1 of 2 applicable resolved')
    expect(html).toContain('<summary>Examples (2)</summary>')
    expect(html).not.toContain('Examples (2) · Correct')
    expect(html).toContain('Grouped scope · <span class="admin-evidence-status admin-evidence-error">Error</span>')
    expect(html).toContain('Occurrence scope · <span class="admin-evidence-status admin-evidence-unresolved">Unresolved</span>')
    expect(html).toContain('Reason missing finding')
    expect(html).toContain('<summary>Target evidence (2)</summary>')
    expect(html).toContain('whole-target-1')
    expect(html).toContain('whole-target-2')
    expect(html).toContain('Checklist snapshot unavailable for Reading 2')
  })

  test('pools standard checklist counts over both required readings and uses readable optional targets', () => {
    const targetId = `passage-occurrence-${'very-long-target-id-'.repeat(5)}`
    const readingOne = {
      ...summary(1, 7, 0), item_id: 4, item_label: 'Long vowel', band: 'Good' as const,
      expected_examples: 8, error_examples: 1, applicable_examples: 8, not_applicable_examples: 0,
      unresolved_examples: 0, item_status: 'SCORED' as const,
      checklist_examples: [{ example_id: 'ship', reading_number: 1, human_line_number: 12, source_text: 'ship',
        scope: 'OCCURRENCE' as const, status: 'ERROR' as const, target_occurrence_ids: [targetId], reason: 'vowel_shift' }],
      target_details: [{ target_occurrence_id: targetId, example: 'ship', location: 'Reference sentence 2, word 5 (passage word 31)',
        context: 'The ship arrived on Sunday.', expected: 'Short vowel' }],
    } as TargetSummary
    const readingTwo: Summary = {
      ...summary(2, 8, 0), item_id: 4, item_label: 'Long vowel', band: 'Good',
      expected_examples: 8, applicable_examples: 8, not_applicable_examples: 0,
      unresolved_examples: 0, item_status: 'SCORED', checklist_examples: [],
    }
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={[{ item_id: 4, item_label: 'Long vowel', band: 'Good' }]}
      summaries={[readingOne, readingTwo]} requiredReadingIndices={[1, 2]} />)

    expect(html).toContain('Reading 1</th>')
    expect(html).toContain('Reading 2</th>')
    expect(html).toContain('15 / 16 applicable examples = 93.8%.')
    expect(html).toContain('Calculated Good; saved Good.')
    expect(html).toContain('Evidence coverage 100%')
    expect(html).toContain('Reference sentence 2, word 5 (passage word 31)')
    expect(html).toContain('Expected: Short vowel')
    expect(html).toContain(targetId)
  })

  test('joins findings to exact reading, item, and target IDs and assigns repeated targets once', () => {
    const checklist: Summary = {
      ...summary(1, 1, 0), item_id: 10, item_label: 'Grouped vowel targets', band: 'Good',
      applicable_examples: 1, not_applicable_examples: 0, unresolved_examples: 0,
      checklist_examples: [
        { example_id: 'grouped-first', reading_number: 1, human_line_number: 12, source_text: 'ship and ships',
          scope: 'GROUPED', status: 'ERROR', target_occurrence_ids: ['target-shared', 'target-second'], reason: 'vowel_shift' },
        { example_id: 'repeated-target', reading_number: 1, human_line_number: 13, source_text: 'repeated example',
          scope: 'OCCURRENCE', status: 'CORRECT', target_occurrence_ids: ['target-shared'], reason: null },
      ],
      target_details: [
        { target_occurrence_id: 'target-shared', example: 'ship', location: 'Reference sentence 1, word 3',
          context: 'The ship arrived.', expected: 'Short vowel' },
        { target_occurrence_id: 'target-second', example: 'ships', location: 'Reference sentence 1, word 4',
          context: 'The ships arrived.', expected: 'Short vowel' },
      ],
    } as TargetSummary
    const shared = { ...detail(1, 'target-shared'), item_id: 10, item_label: 'Grouped vowel targets', example: 'ship',
      location: 'Reference sentence 1, word 3', expected: 'Short vowel', observed: 'Long vowel', assessment_basis: 'PROVISIONAL_SENTENCE_STRESS' as const }
    const matchedSecond = { ...detail(1, 'target-second'), item_id: 10, item_label: 'Grouped vowel targets', expected: null, observed: 'Short vowel' }
    const wrongReading = { ...detail(2, 'target-shared'), item_id: 10, item_label: 'Grouped vowel targets', observed: 'Long vowel' }
    const wrongItem = { ...detail(1, 'target-shared'), item_id: 11, item_label: 'Different item', observed: 'Long vowel' }
    const unmatchedSupplement = { ...detail(1, 'target-unmatched'), item_id: 10, item_label: 'Grouped vowel targets',
      supplementary: true, supplementary_label: 'Supplementary feedback · excluded from primary grade' }
    const uncertain = { ...detail(1, 'target-uncertain'), item_id: 10, item_label: 'Grouped vowel targets',
      outcome: 'UNASSESSABLE' as const, reason: 'No usable audio.' }
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[checklist]} items={[]} requiredReadingIndices={[1, 2]}
      errors={[shared, matchedSecond, wrongReading, wrongItem, unmatchedSupplement]} uncertainties={[uncertain]} hasMoreFindings />)

    expect(html).toContain('admin-evidence-status admin-evidence-error">Error</span>')
    expect(html).toContain('admin-evidence-status admin-evidence-correct">Correct</span>')
    expect(html).toContain('Provisional')
    expect(html).toContain('Observed: Long vowel')
    expect(html).toContain('Detector expected: Not recorded · Observed: Short vowel')
    expect(html).toContain('Uncertain · insufficient evidence')
    expect(html).toContain('Supplementary feedback · excluded from primary grade')
    expect(html).toContain('No saved checklist snapshot for Reading 2.')
    expect(html).toContain('11. Different item')
    expect(html).toContain('loaded pages only')
    expect(html.match(/Confirmed error/g)).toHaveLength(4)
    expect(html.indexOf('Confirmed error')).toBeLessThan(html.indexOf('Example repeated-target'))
  })

  test('legacy summaries and findings remain together by check with uncertainty and pagination context', () => {
    const legacy = { ...summary(1, 6, 1), item_id: 12, item_label: 'Legacy check', expected_examples: 8, error_examples: 1 }
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={[{ item_id: 12, item_label: 'Legacy check', band: 'Good' }]}
      summaries={[legacy]} errors={[detail(1, 'legacy-error')]} uncertainties={[{ ...detail(1, 'legacy-uncertain'), outcome: 'AMBIGUOUS' }]}
      hasMoreFindings />)
    expect(html).toContain('Results and findings')
    expect(html).toContain('legacy-error')
    expect(html).toContain('Uncertain · not confirmed')
    expect(html).toContain('loaded pages only')
    expect(html).not.toContain('No confirmed error examples in selected readings.')
  })

  test('finding-only legacy results are listed under their check without claiming a complete page', () => {
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[]} errors={[detail(3, 'only-finding')]} hasMoreFindings />)
    expect(html).toContain('49. Stress in multisyllable words')
    expect(html).toContain('only-finding')
    expect(html).toContain('Reading 3')
    expect(html).toContain('loaded pages only')
    expect(html).not.toContain('No scored items below Perfect or findings.')
  })

  test('a filtered reading never presents its subset as the pooled checklist score', () => {
    const rows: Summary[] = [
      { ...summary(1, 6, 0), item_id: 9, applicable_examples: 8, checklist_examples: [], unresolved_examples: 0 },
      { ...summary(2, 8, 0), item_id: 9, applicable_examples: 8, checklist_examples: [], unresolved_examples: 0 },
    ]
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[rows[0]!]} requiredReadingIndices={[1, 2]} readingIndex={1} />)
    expect(html).toContain('pooled checklist calculation is unavailable in this filtered view')
    expect(html).toContain('Pooled calculation unavailable while one reading is selected')
    expect(html).not.toContain('6 / 8 applicable examples')
  })

  test('special incidence and percentage items use only backend pooled score breakdowns', () => {
    const incidence = { ...summary(1, 0, 0), item_id: 47, item_label: 'Word endings', band: 'Needs Improvement' as const,
      whole_reading_score: { kind: 'INCIDENCE' as const, correct: null, total: null, errors: 1 } } as ScoreSummary
    const percentage = { ...summary(1, 0, 0), item_id: 48, item_label: 'Measured vowels', band: 'Good' as const,
      whole_reading_score: { kind: 'PERCENTAGE' as const, correct: 9, total: 10, errors: 1 } } as ScoreSummary
    const unclearIncidence = { ...summary(1, 0, 0), item_id: 55, item_label: 'Extra schwa', band: 'Unclear' as const,
      whole_reading_score: { kind: 'INCIDENCE' as const, correct: null, total: null, errors: 2 } } as ScoreSummary
    const html = renderToStaticMarkup(<ResultEvidenceSummary items={[
      { item_id: 47, item_label: 'Word endings', band: 'Needs Improvement' },
      { item_id: 48, item_label: 'Measured vowels', band: 'Good' },
      { item_id: 55, item_label: 'Extra schwa', band: 'Unclear' },
    ]} summaries={[incidence, percentage, unclearIncidence]} requiredReadingIndices={[1, 2]} />)
    expect(html).toContain('1 error event across all readings. Rule: 0 = Perfect, 1 = Needs Improvement, 2+ = Unclear.')
    expect(html).toContain('Calculated Needs Improvement; saved Needs Improvement.')
    expect(html).toContain('9 / 10 measured vowel events with no error = 90%.')
    expect(html).toContain('Calculated Good; saved Good.')
    expect(html).toContain('2 error events across all readings. Rule: 0 = Perfect, 1 = Needs Improvement, 2+ = Unclear.')
    expect(html).toContain('Calculated Unclear; saved Unclear.')
    expect(html).not.toContain('0 / 0 applicable examples')
  })

  test('unscored reasons override calculated bands and include unresolved blockers for special items', () => {
    const unsupported = { ...summary(1, 0, 1), item_id: 54, item_label: 'Unsupported check', band: null,
      item_status: 'UNSCORED' as const, unscored_reason: 'UNSUPPORTED' as const,
      whole_reading_score: { kind: 'INCIDENCE' as const, correct: null, total: null, errors: 0 } } as ScoreSummary
    const incompleteSpecial = { ...summary(1, 0, 1), item_id: 55, item_label: 'Ending event count', band: null,
      item_status: 'UNSCORED' as const, unscored_reason: 'EVIDENCE_INCOMPLETE' as const,
      unresolved_examples: 1, checklist_examples: [{ example_id: 'ending', reading_number: 1, human_line_number: 4,
        source_text: 'needed', scope: 'OCCURRENCE' as const, status: 'UNRESOLVED' as const,
        target_occurrence_ids: [], reason: 'missing_finding' }] } as Summary
    const html = renderToStaticMarkup(<ResultEvidenceSummary summaries={[unsupported, incompleteSpecial]} requiredReadingIndices={[1, 2]} />)

    expect(html).toContain('No calculated band: this feature cannot be assessed yet.')
    expect(html).not.toContain('Calculated Perfect; saved band unavailable')
    expect(html).toContain('Checklist counts do not determine this special score. Band withheld: checklist evidence was incomplete.')
    expect(html).toContain('1 unresolved example is recorded')
    expect(html).toContain('Reason missing finding')
    expect(html).not.toContain('Reading 1, needed: missing finding')
  })

  test('supplementary findings are identified outside the primary score', () => {
    const supplementary = {
      ...detail(1, 'supplementary:word-4:2'),
      scored_in_report: false,
      supplementary: true,
      supplementary_label: 'Supplementary feedback · excluded from primary grade',
    }
    const html = renderToStaticMarkup(<ResultFindingsTable errors={[supplementary]} uncertainties={[]} />)
    expect(html).toContain('Supplementary feedback · excluded from primary grade')
    expect(html).toContain('Check not scored in saved report')
  })

  test('absent or unlocalized errors are not given invented words or positions', () => {
    const noLocations = renderToStaticMarkup(<ResultEvidenceSummary items={page().non_perfect_items} summaries={[]} hasMoreFindings />)
    expect(noLocations).toContain('No error locations loaded.')
    const html = renderToStaticMarkup(<ResultFindingsTable errors={[{ ...detail(1), example: null, location: null, context: null }]} uncertainties={[]} />)
    expect(html).toContain('Word / span not localized')
    expect(html).toContain('Position not recorded')
  })

  test('legacy server positions are not silently presented as one-based reference positions', () => {
    const legacy = { ...detail(1), location: 'Word 160' }
    Reflect.deleteProperty(legacy, 'context')
    const html = renderToStaticMarkup(<ResultFindingsTable errors={[legacy]} uncertainties={[]} />)
    expect(html).toContain('Legacy position (index base unspecified): Word 160')
  })

  test('findings display one-based positions and escaped sentence context in separate columns', () => {
    const html = renderToStaticMarkup(<ResultFindingsTable errors={[{ ...detail(1), context: '<script>context()</script>' }]} uncertainties={page().uncertainties} />)
    expect(html).toContain('Target example')
    expect(html).toContain('Reference position')
    expect(html).toContain('Context')
    expect(html).toContain('Reference sentence 1, word 4 (passage word 4)')
    expect(html).toContain('&lt;script&gt;context()&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('Uncertain · not confirmed')
  })

  test('ambiguity labels distinguish unvalidated detection policy from conflicting evidence', () => {
    const policyRows = [
      { ...detail(1, 'example:policy:1'), outcome: 'AMBIGUOUS' as const,
        reason_code: 'linking_break_policy_uncalibrated', reason: 'Detection policy has not been validated.' },
      { ...detail(1, 'example:policy:2'), outcome: 'AMBIGUOUS' as const,
        reason_code: 'unexpected_linking_break_candidate_uncalibrated', reason: '<script>unsafe()</script>' },
    ]
    const policyHtml = renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={policyRows} />)
    expect(policyHtml.match(/Uncertain · detection policy not validated/g)).toHaveLength(2)
    expect(policyHtml).toContain('Detection policy has not been validated.')
    expect(policyHtml).toContain('&lt;script&gt;unsafe()&lt;/script&gt;')
    expect(policyHtml).not.toContain('<script>')

    const conflictHtml = renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={[{
      ...detail(1), outcome: 'AMBIGUOUS', reason_code: 'pitch_and_duration_disagree',
    }]} />)
    expect(conflictHtml).toContain('Uncertain · conflicting evidence')
    expect(conflictHtml).not.toContain('Uncertain · detection policy not validated')
  })

  test('uncertain and unsupported findings are not presented as confirmed errors', () => {
    const rows = [page().uncertainties[0]!, { ...detail(2, 'example:missing:1'), outcome: 'UNASSESSABLE' as const },
      { ...detail(2, 'example:unsupported:1'), outcome: 'UNSUPPORTED' as const }]
    const html = renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={rows} />)
    expect(html).toContain('Uncertain · not confirmed')
    expect(html).toContain('Uncertain · insufficient evidence')
    expect(html).toContain('Not supported')
    expect(html).toContain('Julia')
    expect(html).toContain('Syllable 1')
    expect(html).not.toContain('Confirmed error</span>')
    expect(html).not.toContain('admin-finding-error')
  })

  test('positive-reference and confidence misses do not imply conflicting measurements', () => {
    for (const reasonCode of ['two_word_verb_pattern_outside_reference', 'sentence_stress_evidence_ambiguous', 'phrase_final_prominence_confounded']) {
      const html = renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={[{
        ...detail(1), outcome: 'AMBIGUOUS', reason_code: reasonCode,
        reason: 'The comparison was not confirmed by the available reference evidence.',
      }]} />)
      expect(html).toContain('Uncertain · not confirmed')
      expect(html).toContain('The comparison was not confirmed by the available reference evidence.')
      expect(html).not.toContain('conflicting evidence')
      expect(html).not.toContain('Confirmed error')
    }
  })

  test('confirmed errors, missing observations and hostile text retain safe labels', () => {
    const row = { ...detail(1), example: '<script>unsafe()</script>', scored_in_report: false }
    const html = renderToStaticMarkup(<ResultFindingsTable errors={[row]} uncertainties={[]} />)
    expect(html).toContain('Confirmed error')
    expect(html).toContain('Check not scored in saved report')
    expect(html).toContain('Not recorded')
    expect(html).toContain('&lt;script&gt;unsafe()&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })

  test('empty, loading, failed and unavailable states do not promise correctness', () => {
    const empty = renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={[]} />)
    expect(empty).toContain('does not establish complete correctness')
    expect(renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={[]} loading />)).toContain('Loading result details')
    expect(renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={[]} error="failed" />)).toContain('could not be loaded')
    expect(renderToStaticMarkup(<ResultFindingsTable errors={[]} uncertainties={[]} available={false} />)).toContain('Detailed results are unavailable')
  })
})

describe('recovery context preflight', () => {
  const reportGeneratedAt = '2026-11-08T00:00:00Z'

  test('shows exact locations and planner reasons while qualifying not-attempted targets', () => {
    const report: RecoveryPreflightReport = {
      report_generated_at: reportGeneratedAt,
      targets: [
        { reading_number: 2, item_id: 1, target_occurrence_id: 'word-192', source_text: 'did', state: 'not_attempted',
          original_blocker: 'target_word_alignment_ambiguous', reason: 'Saved word context bounds are available.' },
        { reading_number: 2, item_id: 49, target_occurrence_id: 'julia-2', source_text: 'Julia', state: 'ineligible',
          original_blocker: 'target_word_alignment_ambiguous', reason: 'Normalized audio for Reading 2 is missing.' },
        { reading_number: 2, item_id: 1, target_occurrence_id: 'little-2', source_text: 'little', state: 'unavailable',
          original_blocker: 'lowest_phone_score_is_tied', reason: 'Stored audio could not be checked. Try again.' },
      ],
    }
    const html = renderToStaticMarkup(<RecoveryPreflightCheck state={{ status: 'loaded', report }} assessmentId="assessment/id"
      session={audioSession} updateSession={() => {}} />)

    expect(html).toContain('Reading 2 · Item 1')
    expect(html).toContain('word-192')
    expect(html).toContain('did')
    expect(html).toContain('Not attempted')
    expect(html).toContain('Saved word context bounds are available.')
    expect(html).toContain('The saved reading could not reliably align this word.')
    expect(html.match(/Listen to source preview/g)).toHaveLength(1)
    expect(html).toContain('Reading 2 · Item 49')
    expect(html).toContain('Ineligible')
    expect(html).toContain('Normalized audio for Reading 2 is missing.')
    expect(html).toContain('Media check unavailable')
    expect(html).toContain('Several sounds received the same lowest score, so the rule could not identify which one was mispronounced.')
    expect(html).toContain('Stored audio could not be checked. Try again.')
  })

  test('explains a confirmed-error recheck without claiming an evidence gap', () => {
    const report: RecoveryPreflightReport = {
      report_generated_at: reportGeneratedAt,
      targets: [{ reading_number: 1, item_id: 13, target_occurrence_id: 'example:checklist-row-164:1', source_text: 'safe',
        state: 'not_attempted', original_blocker: 'target_is_unique_lowest_scoring_phone', reason: 'Saved word context bounds are available.' }],
    }
    const html = renderToStaticMarkup(<RecoveryPreflightCheck state={{ status: 'loaded', report }} />)
    expect(html).toContain('The original assessment flagged this sound as an error. A short-clip recheck may confirm or revise it.')
    expect(html).not.toContain('The original result had an unresolved evidence gap.')
  })

  test('treats an empty preflight as no eligible unresolved or error candidates', () => {
    const report: RecoveryPreflightReport = { report_generated_at: reportGeneratedAt, targets: [] }
    const html = renderToStaticMarkup(<RecoveryPreflightCheck state={{ status: 'loaded', report }} />)
    expect(html).toContain('No eligible unresolved findings or pronunciation errors are available for this check.')
  })
})

describe('Azure clip attempt progress', () => {
  test('shows operator-friendly status for each attempt without exposing internal identifiers or blocker codes', () => {
    const states: RecoveryProgressEntry['state'][] = ['running', 'interrupted', 'failed', 'captured', 'ready_to_rescore']
    const progress: RecoveryProgressEntry[] = states.map((state, index) => ({
      reading_number: index + 1,
      reading_result_id: `private-result-${index + 1}`,
      request_key: `private-request-${index + 1}`,
      state,
      targets: [{ item_id: 49, target_occurrence_id: `internal-target-${index + 1}`, source_text: `word-${index + 1}`, original_blocker: 'provider_phone_score_missing' }],
    }))
    const html = renderToStaticMarkup(<RecoveryProgress progress={progress} />)

    for (const label of ['Clip request reserved', 'Clip request expired', 'Clip request failed', 'Clip response captured', 'Clip registered; ready for rescore']) {
      expect(html).toContain(label)
    }
    expect(html).toContain('The request expired before a response was saved')
    expect(html).toContain('Register the saved response before recalculating scores')
    expect(html).toContain('Explicit recalculation evaluates the saved evidence and may still be inconclusive')
    expect(html).toContain('Item 49')
    expect(html).toContain('The saved reading did not contain enough pronunciation detail for this check.')
    for (const privateValue of ['private-result-', 'private-request-', 'internal-target-', 'provider_phone_score_missing', 'ready_to_rescore']) {
      expect(html).not.toContain(privateValue)
    }
  })

  test('filters progress entries by reading and returns no section for a reading without attempts', () => {
    const progress: RecoveryProgressEntry[] = [
      { reading_number: 1, reading_result_id: 'result-1', request_key: 'request-1', state: 'running', targets: [{ item_id: 4, target_occurrence_id: 'target-1', source_text: 'alpha', original_blocker: 'target_word_alignment_ambiguous' }] },
      { reading_number: 2, reading_result_id: 'result-2', request_key: 'request-2', state: 'ready_to_rescore', targets: [{ item_id: 5, target_occurrence_id: 'target-2', source_text: 'beta', original_blocker: 'provider_phone_score_missing' }] },
    ]

    const html = renderToStaticMarkup(<RecoveryProgress progress={progress} readingIndex={2} />)
    expect(html).toContain('Reading 2')
    expect(html).toContain('beta')
    expect(html).toContain('Item 5')
    expect(html).not.toContain('alpha')
    expect(renderToStaticMarkup(<RecoveryProgress progress={progress} readingIndex={3} />)).toBe('')
  })
})

describe('Azure clip recovery decisions', () => {
  test('shows readable replay outcomes with blocker and clip context only when decisions exist', () => {
    const recovered: RecoveryDecision = {
      reading_number: 1,
      reading_result_id: 'result-1',
      request_key: 'replay-1',
      item_id: 49,
      target_occurrence_id: 'example:julia:1',
      state: 'recovered',
      reason: 'Saved clip replay produced usable evidence.',
      artifact_sha256: 'a'.repeat(64),
      original_blocker: 'missing_finding',
    }
    const otherStates: RecoveryDecision[] = [
      'inconclusive', 'previously_resolved', 'ineligible', 'rejected', 'duplicate',
    ].map((state, index) => ({
      ...recovered,
      reading_result_id: `result-${index + 2}`,
      state,
      reason: state === 'rejected' ? 'registered_clip_audio_unverified'
        : state === 'inconclusive' ? 'recovery_clip_context_edges_unmatched' : `Reason for ${state}.`,
    }))
    const html = renderToStaticMarkup(<RecoveryDecisions decisions={[recovered, ...otherStates]} />)

    expect(html).toContain('Azure clip recovery decisions')
    expect(html).toContain('Evidence source:</strong> Azure clip')
    expect(html).toContain('Checklist item 49')
    expect(html).toContain('Target example:julia:1')
    expect(html).toContain('Original blocker: The saved reading has no detector finding for this target.')
    expect(html).toContain('Azure could not match both ends of the reference phrase. The clip could not confirm this occurrence.')
    expect(html).toContain('The clip audio had not been verified against the original recording when this report was scored.')
    expect(html).toContain(`Artifact SHA-256: ${'a'.repeat(64)}`)
    for (const label of ['Recovered', 'Inconclusive', 'Previously resolved', 'Ineligible', 'Rejected', 'Duplicate']) {
      expect(html).toContain(label)
    }

    expect(renderToStaticMarkup(<RecoveryDecisions />)).toBe('')
    expect(renderToStaticMarkup(<RecoveryDecisions decisions={[recovered]} readingIndex={2} />)).toBe('')
  })

  test('distinguishes an accepted error recheck from an advisory-only conflict', () => {
    const conflict: RecoveryDecision = {
      reading_number: 1, reading_result_id: 'result-recheck', request_key: 'request-recheck', item_id: 13,
      target_occurrence_id: 'example:checklist-row-164:1', state: 'review_conflict',
      reason: 'secondary_clip_disagrees_with_saved_result', artifact_sha256: 'b'.repeat(64),
      conflict: { original_outcome: 'ERROR', clip_outcome: 'CORRECT' },
    }
    const accepted: RecoveryDecision = { ...conflict, state: 'recovered', reason: 'word_label_none', conflict: null }
    const html = renderToStaticMarkup(<RecoveryDecisions decisions={[accepted, conflict]} />)
    expect(html).toContain('Recheck comparison')
    expect(html).toContain('Scoring uses the accepted short-clip recheck for this target. The original error remains in engine evidence.')
    expect(html).not.toContain('Scoring uses the saved result for this target.')
    const differentArtifact = renderToStaticMarkup(<RecoveryDecisions decisions={[{ ...accepted, artifact_sha256: 'c'.repeat(64) }, conflict]} />)
    expect(differentArtifact).toContain('Scoring uses the saved result for this target.')
    expect(differentArtifact).not.toContain('Scoring uses the accepted short-clip recheck')
  })

  test('flags a saved-versus-clip conflict and keeps the saved judgement authoritative', () => {
    const conflict: RecoveryDecision = {
      reading_number: 2,
      reading_result_id: 'result-conflict',
      request_key: 'replay-conflict',
      item_id: 7,
      target_occurrence_id: 'example:ship:2',
      state: 'review_conflict',
      reason: 'secondary_clip_disagrees_with_saved_result',
      artifact_sha256: 'b'.repeat(64),
      conflict: { original_outcome: 'CORRECT', clip_outcome: 'ERROR' },
    }
    const evidence: Summary = {
      ...summary(2, 1, 0),
      item_id: 7,
      target_details: [{
        target_occurrence_id: 'example:ship:2',
        example: 'ship',
        location: 'Reference sentence 5, word 4',
        context: null,
        expected: null,
      }],
    }
    const html = renderToStaticMarkup(<RecoveryDecisions decisions={[conflict]} summaries={[evidence]} />)

    expect(html).toContain('admin-evidence-finding admin-evidence-unresolved')
    expect(html).toContain('Needs review')
    expect(html).toContain('Checklist item 7')
    expect(html).toContain('Target occurrence example:ship:2')
    expect(html).toContain('<strong>ship</strong>')
    expect(html).toContain('Reference sentence 5, word 4')
    expect(html).toContain('Saved result</strong> Correct')
    expect(html).toContain('Azure clip result</strong> Error')
    expect(html).toContain('Scoring uses the saved result for this target.')
    expect(html).toContain('The saved result and the Azure clip disagree.')
  })

  test('shows readable word timing and offers opt-in audio only for playable saved clips', () => {
    const recovered: RecoveryDecision = {
      reading_number: 1,
      reading_result_id: 'result-audio',
      request_key: 'request-audio',
      item_id: 49,
      target_occurrence_id: 'example:julia:1',
      state: 'recovered',
      reason: 'Saved clip replay produced usable evidence.',
      artifact_sha256: 'c'.repeat(64),
      audio_timing: {
        reference_word_id: 'example:julia:1',
        clip_window_100ns: [0, 5_000_000],
        reading_window_100ns: [12_500_000, 17_500_000],
        source_window_100ns: [1_200_000_000, 1_205_000_000],
      },
    }
    const decisions: RecoveryDecision[] = [
      recovered,
      { ...recovered, reading_result_id: 'result-inconclusive', state: 'inconclusive' },
      { ...recovered, reading_result_id: 'result-conflict', state: 'review_conflict' },
      { ...recovered, reading_result_id: 'result-rejected', state: 'rejected' },
      { ...recovered, reading_result_id: 'result-no-key', state: 'recovered', request_key: null },
    ]
    let fetchCalls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => { fetchCalls++; return new Response('RIFF') }) as typeof fetch
    try {
      const html = renderToStaticMarkup(<RecoveryDecisions decisions={decisions} assessmentId="assessment/id" session={audioSession}
        updateSession={() => {}} />)
      expect(html).toContain('Reference word ID: example:julia:1')
      expect(html).toContain('Clip word position: 0.00–0.50 s')
      expect(html).toContain('Reading word position: 1.25–1.75 s')
      expect(html).toContain('Source word position: 120.00–120.50 s')
      expect(html.match(/>Load audio<\/button>/g)).toHaveLength(3)
      expect(html).not.toContain('<audio')
      expect(fetchCalls).toBe(0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('combined details pagination', () => {
  test('merges both finding types without duplicates or adding coverage counts twice', () => {
    const first = page()
    first.errors = [detail(1, 'example:error:1')]
    const next = page()
    next.errors = [detail(2, 'example:error:2')]
    next.uncertainties = [{ ...detail(2), outcome: 'AMBIGUOUS' }]
    const merged = mergeResultDetailsPage(first, next)
    expect(merged.errors).toHaveLength(2)
    expect(merged.uncertainties).toHaveLength(2)
    expect(merged.item_summaries).toEqual(next.item_summaries)
    expect(mergeResultDetailsPage(merged, next).uncertainties).toHaveLength(2)
  })

  test('never combines different assessments or report snapshots', () => {
    const first = page()
    for (const next of [{ ...page(), assessment_id: 'other-student' }, { ...page(), report_generated_at: '2026-11-09T00:00:00Z' }]) {
      expect(mergeResultDetailsPage(first, next)).toBe(next)
    }
  })

  test('keeps the Azure word records from the first page when loading more findings', () => {
    const first = page()
    first.item_summaries = [{
      ...summary(1, 1, 0),
      target_details: [{
        target_occurrence_id: 'example:city:1',
        example: 'city',
        location: null,
        context: null,
        expected: 'ɪ',
        azure_word_responses: [{ observed_word_index: 0, alignment_status: 'MATCHED', response: { Word: 'city' } }],
      }],
    }]
    const next = page()
    next.item_summaries = [{ ...first.item_summaries[0]!, target_details: [] }]
    const merged = mergeResultDetailsPage(first, next)
    expect(merged.item_summaries[0]?.target_details?.[0]?.azure_word_responses?.[0]?.response).toEqual({ Word: 'city' })
  })

  test('keeps first-page recovery progress when loading later finding pages', () => {
    const first = page()
    const progress: RecoveryProgressEntry = {
      reading_number: 1,
      reading_result_id: 'result-1',
      request_key: 'request-1',
      state: 'captured',
      targets: [{ item_id: 49, target_occurrence_id: 'julia', source_text: 'Julia', original_blocker: 'target_word_alignment_ambiguous' }],
    }
    first.recovery_progress = [progress]
    const next = page()

    expect(mergeResultDetailsPage(first, next).recovery_progress).toEqual([progress])
  })

  test('discards first-page recovery progress when report generation changes', () => {
    const first = page()
    first.recovery_progress = [{
      reading_number: 1,
      reading_result_id: 'old-result',
      request_key: 'old-request',
      state: 'ready_to_rescore',
      targets: [{ item_id: 49, target_occurrence_id: 'old-target', source_text: 'Julia', original_blocker: 'target_word_alignment_ambiguous' }],
    }]
    const next = { ...page(), report_generated_at: '2026-11-09T00:00:00Z' }

    expect(mergeResultDetailsPage(first, next)).toBe(next)
  })

  test('keeps first-page recovery decisions when loading later finding pages', () => {
    const first = page()
    const decision: RecoveryDecision = {
      reading_number: 1,
      reading_result_id: 'result-1',
      state: 'recovered',
      reason: 'Saved clip replay produced usable evidence.',
    }
    first.recovery_decisions = [decision]
    const next = page()
    next.recovery_decisions = []

    expect(mergeResultDetailsPage(first, next).recovery_decisions).toEqual([decision])
  })
})
