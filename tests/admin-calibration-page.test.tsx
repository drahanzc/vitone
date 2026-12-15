import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  CalibrationPdfButton,
  CalibrationRegeneratePanel,
  CalibrationRunAnalysis,
  CalibrationRunPicker,
  AdminCalibrationPage,
} from '../src/admin/AdminCalibrationPage'
import type { CalibrationRegenerationStatus, CalibrationRunDetail, CalibrationRunSummary } from '../src/admin/admin-api'
import { CenterAuthContext } from '../src/admin/center-auth-context'

const item = (overrides: Record<string, unknown> = {}) => ({
  item_id: 4,
  status: 'MATCHED',
  band: 'B2',
  r1_unresolved: 0,
  r2_unresolved: 1,
  paired_unresolved: 1,
  ...overrides,
})

function run(overrides: Record<string, unknown> = {}): CalibrationRunSummary {
  return {
    assessment_id: 'assessment-a',
    source_batch_id: 'batch-a',
    source_assessment_id: 'source-a',
    student: 'Student A',
    run: 1,
    generated_at: '2025-04-03T10:00:00Z',
    passage_id: 'passage-1',
    passage_version: 2,
    passage_content_hash: 'content-hash-1',
    engine_build_sha256: 'engine-a',
    scoring_policy_version: 'policy-1',
    report_version: 'report-1',
    not_independent: true,
    r1_engine_unresolved: 0,
    r2_engine_unresolved: 0,
    r1_unresolved: 0,
    r2_unresolved: 1,
    paired_unresolved: 1,
    items: [item()],
    ...overrides,
  } as CalibrationRunSummary
}

const auth = {
  session: { accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 60_000 },
  updateSession: () => {},
  signIn: async () => {},
  signOut: async () => {},
}

function analysisMarkup(selected: CalibrationRunSummary, compatibleRuns: CalibrationRunSummary[], detail: CalibrationRunDetail | null): string {
  return renderToStaticMarkup(<CalibrationRunAnalysis run={selected} compatibleRuns={compatibleRuns}
    detail={detail} detailLoading={false} detailError="" onRetryDetail={() => {}} />)
}

test('saved runs are options in one labeled selector with the active run selected', () => {
  const first = run()
  const second = run({ assessment_id: 'assessment-b', run: 2 })
  const html = renderToStaticMarkup(<CalibrationRunPicker runs={[first, second]}
    selectedRunId={second.assessment_id} onSelect={() => {}} />)

  expect(html).toContain('<span>Saved run</span><select>')
  expect(html).toContain('<option value="assessment-a">Student A — Run 1')
  expect(html).toContain('<option value="assessment-b" selected="">Student A — Run 2')
  expect(html).not.toContain('<table')
})

test('View PDF identifies the selected run and announces that it opens in a new tab', () => {
  const selected = run({ assessment_id: 'assessment-b', student: 'Student B', run: 2 })
  const html = renderToStaticMarkup(<CenterAuthContext.Provider value={auth}>
    <CalibrationPdfButton run={selected} />
  </CenterAuthContext.Provider>)
  expect(html).toContain('aria-label="View PDF for Student B, Run 2 (opens in a new tab)"')
  expect(html).not.toContain('disabled')
})

test('comparison presents items as a list of selectable rows', () => {
  const saved = run({ items: [item(), item({ item_id: 5, band: null })] })
  const html = analysisMarkup(saved, [saved], null)

  expect(html).toContain('<ul class="calibration-item-list" aria-label="Comparison items"')
  expect(html).toContain('<li><button type="button" aria-pressed="true"><strong>Item 4</strong>')
  expect(html).toContain('<li><button type="button" aria-pressed="false"><strong>Item 5</strong><span>No band</span>')
})

test('calibration analysis shows saved zero unresolved counts as zero', () => {
  const saved = run({ r1_unresolved: 0, r2_unresolved: 0, paired_unresolved: 0,
    items: [item({ r1_unresolved: 0, r2_unresolved: 0, paired_unresolved: 0 })] })
  const html = analysisMarkup(saved, [saved], null)

  expect(html).toContain('Reading 1 unresolved</span><strong>0</strong>')
  expect(html).toContain('Reading 2 unresolved</span><strong>0</strong>')
  expect(html).toContain('Paired unresolved</span><strong>0</strong>')
  expect(html).toContain('Non-independent evidence')
})

test('comparison groups compatible loaded runs and shows exact saved example outcomes', () => {
  const first = run()
  const second = run({
    assessment_id: 'assessment-b', run: 10, student: 'Student A',
    items: [item({ status: 'DIFFERENT', band: 'C1', r1_unresolved: 2, r2_unresolved: 3, paired_unresolved: 4 })],
  })
  const earlier = run({ assessment_id: 'assessment-run-2', run: 2 })
  const otherBatch = run({ assessment_id: 'do-not-compare-batch', source_batch_id: 'batch-other' })
  const otherEngine = run({ assessment_id: 'do-not-compare-build', engine_build_sha256: 'engine-other' })
  const otherStudent = run({ assessment_id: 'do-not-compare-student', student: 'Student B' })
  const otherPassage = run({ assessment_id: 'do-not-compare-passage', passage_content_hash: 'different-content' })
  const detail = {
    summary: first,
    examples: [{
      item_id: 4,
      example_id: 'exact-example-7',
      source_text: 'The exact saved phrase stays intact.',
      human_line_number: 18,
      scope: 'OCCURRENCE',
      paired_status: 'UNRESOLVED',
      r1_engine_status: 'ERROR',
      r2_engine_status: 'CORRECT',
      r1_effective_status: 'UNRESOLVED',
      r2_effective_status: 'CORRECT',
    }],
  } as unknown as CalibrationRunDetail
  const html = analysisMarkup(first, [second, earlier, first, otherBatch, otherEngine, otherStudent, otherPassage], detail)

  expect(html).toContain('3 compatible loaded runs')
  expect(html).toContain('<strong>1</strong> item with changed band or status')
  expect([...html.matchAll(/<th scope="row"[^>]*>Run (\d+)<\/th>/g)].map(match => match[1])).toEqual(['1', '2', '10'])
  expect(html).toContain('batch-a')
  expect(html).toContain('engine-a')
  expect(html).not.toContain('do-not-compare-batch')
  expect(html).not.toContain('do-not-compare-build')
  expect(html).not.toContain('do-not-compare-passage')
  expect(html).not.toContain('do-not-compare-student')
  expect(html).toContain('Example exact-example-7')
  expect(html).toContain('The exact saved phrase stays intact.')
  expect(html).toContain('Reference line 18')
  expect(html).toContain('Reading 1 · effective')
  expect(html).toContain('Unresolved')
  expect(html).toContain('Error')
  expect(html).toContain('Correct')
})

test('null paired status for a whole-reading example is shown as not applicable', () => {
  const wholeReading = run({
    paired_unresolved: 0,
    items: [item({ paired_unresolved: 0 })],
  })
  const detail = {
    summary: wholeReading,
    examples: [{
      item_id: 4,
      example_id: 'whole-reading-example',
      source_text: 'The entire reading is assessed together.',
      human_line_number: null,
      scope: 'WHOLE_READING',
      paired_status: null,
      r1_engine_status: 'CORRECT',
      r2_engine_status: 'CORRECT',
      r1_effective_status: 'CORRECT',
      r2_effective_status: 'CORRECT',
    }],
  } as unknown as CalibrationRunDetail
  const html = analysisMarkup(wholeReading, [wholeReading], detail)

  expect(html).toContain('<dt>Paired</dt><dd>Not applicable</dd>')
  expect(html).toContain('Reference line —')
  expect(html).toContain('Paired unresolved</span><strong>0</strong>')
  expect(html).toContain('Reading 1 unresolved</span><strong>0</strong>')
})

test('calibration page uses center auth and presents the workspace while loading', () => {
  const html = renderToStaticMarkup(<CenterAuthContext.Provider value={auth}>
    <AdminCalibrationPage />
  </CenterAuthContext.Provider>)

  expect(html).toContain('<h1>Calibration runs</h1>')
  expect(html).toContain('saved calibration evidence')
  expect(html).toContain('Loading saved calibration runs…')
})

const regenerationStatus = (overrides: Partial<CalibrationRegenerationStatus> = {}): CalibrationRegenerationStatus => ({
  total: 21,
  in_progress: 0,
  failed: 0,
  last_regenerated_at: null,
  engine_build_sha256: 'b'.repeat(64),
  ...overrides,
})

const noop = () => {}

test('regenerate panel says no Azure request is made and asks for confirmation before replacing reports', () => {
  const idle = renderToStaticMarkup(<CalibrationRegeneratePanel status={regenerationStatus()} busy={false} error=""
    confirming={false} onAsk={noop} onCancel={noop} onConfirm={noop} />)
  expect(idle).toContain('Regenerate calibration')
  expect(idle).toContain('No Azure request is made')
  expect(idle).not.toContain('Confirm regenerate')

  const confirming = renderToStaticMarkup(<CalibrationRegeneratePanel status={regenerationStatus()} busy={false} error=""
    confirming onAsk={noop} onCancel={noop} onConfirm={noop} />)
  expect(confirming).toContain('Confirm regenerate')
  expect(confirming).toContain('Cancel')
  expect(confirming).toContain('previous reports are not kept')
})

test('regenerate panel locks while runs are rescored and reports failures and the last build', () => {
  const working = renderToStaticMarkup(<CalibrationRegeneratePanel status={regenerationStatus({ in_progress: 4 })} busy={false}
    error="" confirming={false} onAsk={noop} onCancel={noop} onConfirm={noop} />)
  expect(working).toContain('Regenerating…')
  expect(working).toContain('4 runs are being rescored')
  expect(working).toContain('disabled')

  const failed = renderToStaticMarkup(<CalibrationRegeneratePanel status={regenerationStatus({ failed: 1, last_regenerated_at: '2025-04-03T10:00:00Z' })}
    busy={false} error="" confirming={false} onAsk={noop} onCancel={noop} onConfirm={noop} />)
  expect(failed).toContain('Retry regeneration')
  expect(failed).toContain('1 run could not be regenerated')
  expect(failed).toContain('b'.repeat(64))
})
