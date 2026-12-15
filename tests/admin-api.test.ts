import { afterEach, describe, expect, test } from 'bun:test'
import { CenterApiError, createAssessmentReportShare, getAssessmentReport, getAssessmentReportShare, getAssessmentResultDetails, getCalibrationRegeneration, getCalibrationRun, getCalibrationRunPdf, getCalibrationRuns, startCalibrationRegeneration, getCenterReportPdf, getLinkAssessments, getLinkedAssessment, getRecoveryAudio, getRecoveryPreflight, getRecoveryPreview, rerunAssessment, retryAssessment, revokeAssessmentReportShare, type CenterSession } from '../src/admin/admin-api'

const session: CenterSession = { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600_000 }
const originalFetch = globalThis.fetch

afterEach(() => { globalThis.fetch = originalFetch })

test('reads calibration pages and details with bearer auth, no caching, and encoded inputs', async () => {
  const abort = new AbortController()
  const paths: string[] = []
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    paths.push(url.pathname)
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
    expect(init?.cache).toBe('no-store')
    expect(init?.signal).toBe(abort.signal)
    if (url.pathname.endsWith('/runs')) {
      expect(url.searchParams.get('after')).toBe('cursor+/')
      return Response.json({ runs: [], next_cursor: null })
    }
    expect(url.pathname.endsWith('/runs/run%2Fid')).toBe(true)
    return Response.json({ error: { code: 'NOT_FOUND', message: 'Calibration run not found.' } }, { status: 404 })
  }) as typeof fetch

  expect(await getCalibrationRuns(session, () => {}, 'cursor+/', abort.signal)).toEqual({ runs: [], next_cursor: null })
  await expect(getCalibrationRun(session, () => {}, 'run/id', abort.signal)).rejects.toThrow('Calibration run not found.')
  expect(paths).toHaveLength(2)
})

test('starts calibration regeneration with a POST and reads its progress uncached', async () => {
  const calls: Array<{ path: string; method: string | undefined; cache: RequestCache | undefined }> = []
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    calls.push({ path: url.pathname, method: init?.method, cache: init?.cache })
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
    if (url.pathname.endsWith('/regenerate')) return Response.json({ requested: 21, skipped: 0 }, { status: 202 })
    return Response.json({ total: 21, in_progress: 3, failed: 0, last_regenerated_at: null, engine_build_sha256: 'a'.repeat(64) })
  }) as typeof fetch

  expect(await startCalibrationRegeneration(session, () => {})).toEqual({ requested: 21, skipped: 0 })
  expect((await getCalibrationRegeneration(session, () => {})).in_progress).toBe(3)
  expect(calls).toEqual([
    { path: '/api/calibration/regenerate', method: 'POST', cache: undefined },
    { path: '/api/calibration/regeneration', method: undefined, cache: 'no-store' },
  ])
})

test('loads the selected calibration PDF as an authenticated, uncached blob', async () => {
  const controller = new AbortController()
  globalThis.fetch = (async (input, init) => {
    expect(String(input)).toEndWith('/api/calibration/runs/run%2Ftwo/report.pdf')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
    expect(new Headers(init?.headers).get('Accept')).toBe('application/pdf')
    expect(init?.cache).toBe('no-store')
    expect(init?.signal).toBe(controller.signal)
    return new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } })
  }) as typeof fetch

  const pdf = await getCalibrationRunPdf('run/two', session, () => {}, controller.signal)
  expect(pdf.type).toBe('application/pdf')
  expect(await pdf.text()).toBe('%PDF-1.7')
})

describe('center assessment API', () => {
  test('requests a completed page with its cursor and bearer token', async () => {
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain('/assessment-links/link/assessments?limit=5&cursor=next&status=COMPLETED')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      return Response.json({ items: [], next_cursor: null })
    }) as typeof fetch
    expect(await getLinkAssessments('link', session, () => {}, 'next', 'COMPLETED')).toEqual({ items: [], next_cursor: null })
  })

  test('queues rescoring using an authenticated POST with an encoded submission ID', async () => {
    globalThis.fetch = (async (input, init) => {
      expect(String(input).endsWith('/assessments/student%2Fid/rerun')).toBe(true)
      expect(init?.method).toBe('POST')
      expect(init?.body).toBeUndefined()
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      return Response.json({ id: 'student/id', status: 'UPLOADED', completed_at: null }, { status: 202 })
    }) as typeof fetch
    const queued = await rerunAssessment('student/id', session, () => {})
    expect(queued.status).toBe('UPLOADED')
    expect(queued.completed_at).toBeNull()
  })

  test('retries a failed assessment with an authenticated POST and surfaces conflicts', async () => {
    let calls = 0
    globalThis.fetch = (async (input, init) => {
      calls++
      expect(String(input).endsWith('/assessments/student%2Fid/retry')).toBe(true)
      expect(init?.method).toBe('POST')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      return calls === 1 ? Response.json({ id: 'student/id', status: 'UPLOADED' }, { status: 202 })
        : Response.json({ error: { code: 'CONFLICT', message: 'Assessment is not failed.' } }, { status: 409 })
    }) as typeof fetch
    expect((await retryAssessment('student/id', session, () => {})).status).toBe('UPLOADED')
    await expect(retryAssessment('student/id', session, () => {})).rejects.toThrow('Assessment is not failed.')
    expect(calls).toBe(2)
  })

  test('sends the rebuild query option only when explicitly enabled', async () => {
    for (const rebuild of [false, true]) {
      globalThis.fetch = (async (input, init) => {
        const url = new URL(String(input), 'http://localhost')
        expect(url.searchParams.get('rebuild_word_alignment')).toBe(rebuild ? 'true' : null)
        expect(init?.method).toBe('POST')
        expect(init?.body).toBeUndefined()
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
        return Response.json({ id: 'id', status: 'UPLOADED' }, { status: 202 })
      }) as typeof fetch
      expect((await rerunAssessment('id', session, () => {}, { rebuild_word_alignment: rebuild })).status).toBe('UPLOADED')
    }
  })

  test('surfaces rerun conflicts without automatically submitting another rerun', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      return Response.json({ error: { code: 'CONFLICT', message: 'Assessment is already processing.' } }, { status: 409 })
    }) as typeof fetch
    try {
      await rerunAssessment('id', session, () => {})
      throw new Error('Expected a conflict')
    } catch (error) {
      expect(error).toBeInstanceOf(CenterApiError)
      expect((error as CenterApiError).status).toBe(409)
      expect((error as Error).message).toBe('Assessment is already processing.')
    }
    expect(calls).toBe(1)
  })

  test('refreshes an expired authorization before queuing a rerun', async () => {
    const paths: string[] = []
    globalThis.fetch = (async (input, init) => {
      paths.push(String(input))
      if (String(input).endsWith('/auth/refresh')) {
        return Response.json({ access_token: 'rerun-access', refresh_token: 'rerun-refresh', expires_in: 3600 })
      }
      expect(init?.method).toBe('POST')
      const token = new Headers(init?.headers).get('Authorization')
      if (token === 'Bearer access') return new Response(null, { status: 401 })
      expect(token).toBe('Bearer rerun-access')
      expect(String(input).endsWith('/rerun?rebuild_word_alignment=true')).toBe(true)
      return Response.json({ id: 'id', status: 'UPLOADED' }, { status: 202 })
    }) as typeof fetch
    let refreshed: CenterSession | null = null
    expect((await rerunAssessment('id', session, value => { refreshed = value }, { rebuild_word_alignment: true })).status).toBe('UPLOADED')
    expect(refreshed?.accessToken).toBe('rerun-access')
    expect(paths).toHaveLength(3)
  })

  test('loads the student email from the authenticated detail endpoint', async () => {
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain('/assessments/student%2Fid')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      expect(init?.cache).toBe('no-store')
      return Response.json({ id: 'student/id', learner_email: 'student@example.test' })
    }) as typeof fetch
    const detail = await getLinkedAssessment('student/id', session, () => {})
    expect(detail.learner_email).toBe('student@example.test')
  })

  test('loads the saved report snapshot without caching', async () => {
    globalThis.fetch = (async (input, init) => {
      expect(String(input).endsWith('/assessments/student%2Fid/report')).toBe(true)
      expect(init?.cache).toBe('no-store')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      return Response.json({ assessment_id: 'student/id', generated_at: '2026-11-11T08:22:22Z', content: { items: [] } })
    }) as typeof fetch
    expect((await getAssessmentReport('student/id', session, () => {})).assessment_id).toBe('student/id')
  })

  test('loads per-reading results with authorization, encoded paging, and optional Azure word records', async () => {
    const controller = new AbortController()
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      expect(url.pathname).toContain('/assessments/student%2Fid/results')
      expect(url.searchParams.get('reading_index')).toBe('2')
      expect(url.searchParams.get('limit')).toBe('50')
      expect(url.searchParams.get('cursor')).toBe('opaque+/cursor')
      expect(url.searchParams.get('include_uncertainties')).toBe('true')
      expect(url.searchParams.get('include_azure_word_responses')).toBe('true')
      expect(init?.cache).toBe('no-store')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      expect(init?.signal).toBe(controller.signal)
      return Response.json({ assessment_id: 'student/id', readings: [{ reading_index: 2, details_available: true }], errors: [], next_cursor: null })
    }) as typeof fetch
    const details = await getAssessmentResultDetails('student/id', session, () => {}, {
      readingIndex: 2, cursor: 'opaque+/cursor', includeUncertainties: true, includeAzureWordResponses: true, signal: controller.signal,
    })
    expect(details.readings[0]?.reading_index).toBe(2)
    expect(details.errors).toEqual([])
  })

  test('the all-readings request omits the reading filter and surfaces unavailable results', async () => {
    globalThis.fetch = (async (input) => {
      expect(String(input)).not.toContain('reading_index')
      expect(String(input)).not.toContain('include_uncertainties')
      expect(String(input)).not.toContain('include_azure_word_responses')
      return Response.json({ error: { code: 'REPORT_NOT_READY', message: 'Report is not ready.' } }, { status: 409 })
    }) as typeof fetch
    await expect(getAssessmentResultDetails('id', session, () => {})).rejects.toBeInstanceOf(CenterApiError)
  })

  test('downloads PDF bytes with authorization', async () => {
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain('/assessments/student%2Fid/report.pdf')
      const headers = new Headers(init?.headers)
      expect(headers.get('Authorization')).toBe('Bearer access')
      expect(headers.get('Accept')).toBe('application/pdf')
      return new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } })
    }) as typeof fetch
    const pdf = await getCenterReportPdf('student/id', session, () => {})
    expect(pdf.type).toBe('application/pdf')
    expect(await pdf.text()).toBe('%PDF-1.7')
  })

  test('loads a saved recovery WAV through the authenticated, uncached endpoint', async () => {
    const controller = new AbortController()
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain('/assessments/student%2Fid/results/recovery-audio/request%2Fkey')
      expect(new Headers(init?.headers).get('Accept')).toBe('audio/wav')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      expect(init?.cache).toBe('no-store')
      expect(init?.signal).toBe(controller.signal)
      return new Response('RIFF-wav-bytes', { headers: { 'Content-Type': 'audio/wav' } })
    }) as typeof fetch

    const audio = await getRecoveryAudio('student/id', 'request/key', session, () => {}, controller.signal)
    expect(audio.type).toBe('audio/wav')
    expect(await audio.text()).toBe('RIFF-wav-bytes')
  })

  test('checks saved recovery context with an optional reading filter, authorization, no cache, and cancellation', async () => {
    const controller = new AbortController()
    const requestCalls: string[] = []
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      requestCalls.push(url.toString())
      expect(url.pathname).toBe('/assessments/student%2Fid/results/recovery-preflight')
      expect(init?.method).toBeUndefined()
      expect(init?.cache).toBe('no-store')
      expect(new Headers(init?.headers).get('Accept')).toBe('application/json')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      expect(init?.signal).toBe(requestCalls.length === 1 ? controller.signal : undefined)
      return Response.json({
        report_generated_at: '2026-11-08T00:00:00Z',
        targets: [{ reading_number: 2, item_id: 1, target_occurrence_id: 'target-2', source_text: 'did',
          state: 'not_attempted', original_blocker: 'target_word_alignment_ambiguous', reason: 'Saved word bounds are available.' }],
      })
    }) as typeof fetch

    const selected = await getRecoveryPreflight('student/id', session, () => {}, { readingIndex: 2, signal: controller.signal })
    expect(new URL(requestCalls[0]!).searchParams.get('reading_index')).toBe('2')
    expect(selected.targets[0]?.target_occurrence_id).toBe('target-2')

    await getRecoveryPreflight('student/id', session, () => {})
    expect(new URL(requestCalls[1]!).searchParams.has('reading_index')).toBe(false)
    expect(requestCalls).toHaveLength(2)
  })

  test('loads a source preview scoped to one target and immutable report through the authenticated, uncached endpoint', async () => {
    const controller = new AbortController()
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      expect(url.pathname).toBe('/assessments/student%2Fid/results/recovery-preview')
      expect(url.searchParams.get('reading_index')).toBe('2')
      expect(url.searchParams.get('item_id')).toBe('1')
      expect(url.searchParams.get('target_occurrence_id')).toBe('target&/1')
      expect(url.searchParams.get('report_generated_at')).toBe('2026-11-08T00:00:00Z')
      expect(init?.method).toBeUndefined()
      expect(init?.cache).toBe('no-store')
      expect(init?.signal).toBe(controller.signal)
      expect(new Headers(init?.headers).get('Accept')).toBe('audio/wav')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      return new Response('source-wav-bytes', { headers: { 'Content-Type': 'audio/wav' } })
    }) as typeof fetch

    const audio = await getRecoveryPreview('student/id', session, () => {}, {
      readingIndex: 2,
      itemId: 1,
      targetOccurrenceId: 'target&/1',
      reportGeneratedAt: '2026-11-08T00:00:00Z',
      signal: controller.signal,
    })
    expect(audio.type).toBe('audio/wav')
    expect(await audio.text()).toBe('source-wav-bytes')
  })

  test('refreshes an unauthorized session before retrying a PDF download', async () => {
    let calls = 0
    globalThis.fetch = (async (input, init) => {
      calls++
      if (String(input).endsWith('/auth/refresh')) {
        return Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })
      }
      const token = new Headers(init?.headers).get('Authorization')
      if (token === 'Bearer access') return new Response(null, { status: 401 })
      expect(token).toBe('Bearer new-access')
      return new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } })
    }) as typeof fetch
    let refreshed: CenterSession | null = null
    const pdf = await getCenterReportPdf('id', session, next => { refreshed = next })
    expect(await pdf.text()).toBe('%PDF-1.7')
    expect(refreshed?.accessToken).toBe('new-access')
    expect(calls).toBe(3)
  })

  test('surfaces PDF endpoint errors', async () => {
    globalThis.fetch = (async () => Response.json({ error: { message: 'Report is not ready.' } }, { status: 409 })) as typeof fetch
    await expect(getCenterReportPdf('id', session, () => {})).rejects.toBeInstanceOf(CenterApiError)
  })

  test('loads current owner share state without using a cached response', async () => {
    const controller = new AbortController()
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain('/assessments/student%2Fid/report-share')
      expect(init?.method).toBeUndefined()
      expect(init?.cache).toBe('no-store')
      expect(init?.signal).toBe(controller.signal)
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      return Response.json({ share: null })
    }) as typeof fetch
    expect(await getAssessmentReportShare('student/id', session, () => {}, controller.signal)).toEqual({ share: null })
  })

  test('creates and revokes an owner share with explicit authenticated mutations', async () => {
    const calls: Array<{ method: string | undefined; body: BodyInit | null | undefined }> = []
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain('/assessments/student%2Fid/report-share')
      expect(init?.cache).toBe('no-store')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access')
      calls.push({ method: init?.method, body: init?.body })
      if (init?.method === 'POST') {
        return Response.json({
          share_url: 'https://example.test/shared-reports/token',
          created_at: '2026-11-17T00:00:00Z',
          report_generated_at: '2026-11-16T00:00:00Z',
        }, { status: 201 })
      }
      return new Response(null, { status: 204 })
    }) as typeof fetch
    const created = await createAssessmentReportShare('student/id', session, () => {})
    expect(created.share_url).toBe('https://example.test/shared-reports/token')
    await revokeAssessmentReportShare('student/id', session, () => {})
    expect(calls).toEqual([{ method: 'POST', body: undefined }, { method: 'DELETE', body: undefined }])
  })

  test('refreshes an expired response before retrying the share-state request', async () => {
    const paths: string[] = []
    globalThis.fetch = (async (input, init) => {
      paths.push(String(input))
      if (String(input).endsWith('/auth/refresh')) {
        return Response.json({ access_token: 'share-access', refresh_token: 'share-refresh', expires_in: 3600 })
      }
      const authorization = new Headers(init?.headers).get('Authorization')
      if (authorization === 'Bearer access') return new Response(null, { status: 401 })
      expect(authorization).toBe('Bearer share-access')
      return Response.json({ share: null })
    }) as typeof fetch
    let refreshed: CenterSession | null = null
    expect(await getAssessmentReportShare('id', session, next => { refreshed = next })).toEqual({ share: null })
    expect(refreshed?.accessToken).toBe('share-access')
    expect(paths).toHaveLength(3)
  })
})
