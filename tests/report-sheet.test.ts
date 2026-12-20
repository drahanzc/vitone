import { describe, expect, test } from 'bun:test'
import type { AssessmentResultDetails } from '../src/admin/admin-api'
import { buildFindingRows, findingsCsv } from '../src/admin/report-sheet'

describe('buildFindingRows', () => {
  test('populates reason from findings or alignment explanation and attaches azure_word_responses', () => {
    const rawWord = { Word: 'asked', Offset: 10_000_000, Duration: 5_000_000, PronunciationAssessment: { AccuracyScore: 62 } }
    const data: Pick<AssessmentResultDetails, 'item_summaries' | 'non_perfect_items' | 'errors' | 'uncertainties'> = {
      non_perfect_items: [],
      errors: [
        {
          reading_index: 1,
          item_id: 5,
          item_label: 'Blends consonant clusters smoothly',
          target_occurrence_id: 'occ-1',
          example: 'asked',
          location: 'line 1',
          context: 'She asked',
          expected: 'skt',
          observed: 'sk',
          reason_code: 'cluster_simplified',
          reason: 'Final consonant cluster was simplified',
          scored_in_report: true,
        },
      ],
      uncertainties: [],
      item_summaries: [
        {
          reading_index: 1,
          item_id: 5,
          item_label: 'Blends consonant clusters smoothly',
          correct_examples: 0,
          error_examples: 1,
          unresolved_examples: 1,
          target_details: [
            {
              target_occurrence_id: 'occ-1',
              word_id: 'word-10',
              azure_word_responses: [
                { observed_word_index: 4, alignment_status: 'MATCHED', response: rawWord },
              ],
            },
            {
              target_occurrence_id: 'occ-2',
              word_id: 'word-12',
              alignment_explanation: 'Matched two candidate words in Azure transcript.',
              azure_word_responses: [],
            },
          ],
          checklist_examples: [
            {
              example_id: 'ex-1',
              reading_number: 1,
              human_line_number: 1,
              source_text: 'asked',
              scope: 'OCCURRENCE',
              status: 'ERROR',
              reason: null,
              target_occurrence_ids: ['occ-1'],
            },
            {
              example_id: 'ex-2',
              reading_number: 1,
              human_line_number: 2,
              source_text: 'streets',
              scope: 'OCCURRENCE',
              status: 'UNRESOLVED',
              reason: 'target_word_alignment_ambiguous',
              target_occurrence_ids: ['occ-2'],
            },
          ],
        },
      ],
    }

    const rows = buildFindingRows(data)
    expect(rows).toHaveLength(2)

    expect(rows[0]?.readings[0]?.reason).toBe('Final consonant cluster was simplified')
    expect(rows[0]?.readings[0]?.azureWordResponses).toEqual([
      { observed_word_index: 4, alignment_status: 'MATCHED', response: rawWord },
    ])

    expect(rows[1]?.readings[0]?.reason).toBe('Matched two candidate words in Azure transcript.')
    expect(rows[1]?.readings[0]?.azureWordResponses).toEqual([])
  })

  test('marks an example as an omission only in the reading where its word was left out', () => {
    const example = (reading_number: number) => ({
      example_id: 'to', reading_number, human_line_number: 1, source_text: 'to', scope: 'OCCURRENCE' as const,
      status: 'UNRESOLVED' as const, target_occurrence_ids: ['example:to:1'], reason: 'target_word_alignment_unassessable',
    })
    const summary = (reading_index: number) => ({
      reading_index, item_id: 43, item_label: 'Unstressed function words', correct_examples: 0, error_examples: 0,
      unresolved_examples: 1, expected_examples: 1, uncertain_examples: 1, details_available: true,
      uncertainty_affects_band: false, checklist_examples: [example(reading_index)],
    })
    const data = {
      non_perfect_items: [], item_summaries: [summary(1), summary(2)] as AssessmentResultDetails['item_summaries'],
      omissions: [{ item_id: 43, example_id: 'to', example: 'to', reading_number: 2 }],
    }
    const [row] = buildFindingRows(data)
    expect(row.readings.map(reading => reading.omitted)).toEqual([false, true])
    expect(findingsCsv([row], [1, 2]).split('\n')[1]).toContain('Unresolved,')
    expect(findingsCsv([row], [1, 2])).toContain('Unresolved (Omission)')
    // Older servers send no omissions: nothing is labelled.
    expect(buildFindingRows({ ...data, omissions: undefined })[0].readings.some(reading => reading.omitted)).toBe(false)
  })
})
