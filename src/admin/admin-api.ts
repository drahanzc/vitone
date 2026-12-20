import { apiUrl, type components } from '../api'

const REFRESH_BEFORE_EXPIRY_MS = 45_000
// The refresh token is an HttpOnly cookie the browser sends on its own; scripts can neither read
// nor store it. Cross-origin requests must opt in, and the header lets the server reject forged
// cross-site requests (browsers only allow it cross-origin after a CORS preflight).
const COOKIE_REQUEST: RequestInit = { credentials: 'include', headers: { 'X-Requested-With': 'ape-ui' } }

export type CenterSession = {
  accessToken: string
  expiresAt: number
}

export type CenterProfile = components['schemas']['MeResponse']
export type PassageChoice = components['schemas']['PassageChoice']
export type AssessmentLink = components['schemas']['AssessmentLinkResponse']
export type AssessmentListItem = components['schemas']['AssessmentListItem']
export type AssessmentPage = components['schemas']['AssessmentPage']
export type LinkComparison = components['schemas']['LinkComparison']
export type ComparisonRow = components['schemas']['ComparisonRow']
export type ComparisonResult = components['schemas']['ComparisonResult']
export type CalibrationRunPage = components['schemas']['CalibrationRunPage']
export type CalibrationRunSummary = components['schemas']['CalibrationRunSummary']
export type CalibrationRunDetail = components['schemas']['CalibrationRunDetail']
export type CalibrationRegenerationQueued = components['schemas']['CalibrationRegenerationQueued']
export type CalibrationRegenerationStatus = components['schemas']['CalibrationRegenerationStatus']
export type CreateLinkRequest = components['schemas']['CreateLinkRequest']
export type AssessmentResultDetails = components['schemas']['AssessmentResultDetails']
export type RecoveryResponseView = components['schemas']['RecoveryResponseView']
export type RecoveryPreflightTarget = components['schemas']['RecoveryPreflightTarget']
export type RecoveryPreflightReport = components['schemas']['RecoveryPreflightReport']
export type AssessmentReport = components['schemas']['AssessmentReport']
export type ReportShareLink = components['schemas']['ReportShareLink']
export type ReportShareState = components['schemas']['ReportShareState']

export class CenterApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'CenterApiError'
    this.status = status
    this.code = code
  }
}

let refreshInFlight: Promise<CenterSession> | null = null

function readError(response: Response): Promise<CenterApiError> {
  return response.json().then((body: unknown) => {
    const error = body as { error?: { code?: string; message?: string } }
    return new CenterApiError(
      error.error?.message || 'The request could not be completed. Please try again.',
      response.status,
      error.error?.code,
    )
  }).catch(() => new CenterApiError('The request could not be completed. Please try again.', response.status))
}

async function jsonRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), init)
  if (!response.ok) throw await readError(response)
  if (response.status === 204) return undefined as T
  return await response.json() as T
}

// The short-lived access token is kept in memory only: never in web storage and never written to
// disk. A new tab or a reload starts without it and restores it from the refresh cookie.
let memorySession: CenterSession | null = null

export function readCenterSession(): CenterSession | null {
  return memorySession
}

export function writeCenterSession(session: CenterSession | null): void {
  memorySession = session
}

function sessionFromTokens(tokens: components['schemas']['AuthTokensResponse']): CenterSession {
  return {
    accessToken: tokens.access_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
  }
}

export async function loginCenter(email: string, password: string): Promise<CenterSession> {
  const tokens = await jsonRequest<components['schemas']['AuthTokensResponse']>('/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password } satisfies components['schemas']['LoginRequest']),
  })
  const session = sessionFromTokens(tokens)
  writeCenterSession(session)
  return session
}

function isFresh(session: CenterSession): boolean {
  return session.expiresAt > Date.now() + REFRESH_BEFORE_EXPIRY_MS
}

/** Exchanges the refresh cookie for a new access token. `stale` is the token the caller found expired. */
async function refreshCenterSession(stale: CenterSession | null): Promise<CenterSession> {
  const stored = readCenterSession()
  // Another request already replaced the token the caller holds.
  if (stored && stored.accessToken !== stale?.accessToken && isFresh(stored)) return stored
  if (refreshInFlight) return refreshInFlight

  const pending = jsonRequest<components['schemas']['AuthTokensResponse']>('/auth/refresh', {
    method: 'POST',
    ...COOKIE_REQUEST,
  }).then(sessionFromTokens)
  refreshInFlight = pending
  try {
    const refreshed = await pending
    writeCenterSession(refreshed)
    return refreshed
  } finally {
    if (refreshInFlight === pending) refreshInFlight = null
  }
}

/**
 * Restores a signed-in session from the refresh cookie, for a new tab or a reload.
 * Resolves to null when there is no valid cookie (or the server cannot be reached).
 */
export async function restoreCenterSession(): Promise<CenterSession | null> {
  try {
    return await refreshCenterSession(null)
  } catch {
    return null
  }
}

export async function getFreshCenterSession(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<CenterSession> {
  const current = readCenterSession() ?? session
  if (isFresh(current)) return current
  try {
    const refreshed = await refreshCenterSession(current)
    onSessionChange(refreshed)
    return refreshed
  } catch (error) {
    writeCenterSession(null)
    onSessionChange(null)
    throw error
  }
}

async function centerFetch(
  path: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  init?: RequestInit,
): Promise<Response> {
  let current = await getFreshCenterSession(session, onSessionChange)

  const send = (accessToken: string) => {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${accessToken}`)
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    return fetch(apiUrl(path), { ...init, headers })
  }

  let response = await send(current.accessToken)
  if (response.status === 401) {
    try {
      current = await refreshCenterSession(current)
      onSessionChange(current)
      response = await send(current.accessToken)
    } catch (error) {
      writeCenterSession(null)
      onSessionChange(null)
      throw error
    }
  }
  if (response.status === 401) {
    writeCenterSession(null)
    onSessionChange(null)
  }
  if (!response.ok) throw await readError(response)
  return response
}

export async function centerRequest<T>(
  path: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  init?: RequestInit,
): Promise<T> {
  const response = await centerFetch(path, session, onSessionChange, init)
  if (response.status === 204) return undefined as T
  return await response.json() as T
}

/** Saved checklist statuses of every completed submission for one assessment link. */
export function getLinkComparison(
  linkId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<LinkComparison> {
  return centerRequest(`/assessment-links/${encodeURIComponent(linkId)}/comparison`, session, onSessionChange, { cache: 'no-store', signal })
}

export function getCalibrationRuns(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  after?: string,
  signal?: AbortSignal,
): Promise<CalibrationRunPage> {
  const query = after ? '?' + new URLSearchParams({ after }).toString() : ''
  return centerRequest('/api/calibration/runs' + query, session, onSessionChange, { cache: 'no-store', signal })
}

export function getCalibrationRun(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  id: string,
  signal?: AbortSignal,
): Promise<CalibrationRunDetail> {
  return centerRequest('/api/calibration/runs/' + encodeURIComponent(id), session, onSessionChange, { cache: 'no-store', signal })
}

/** Queues an in-place rescore of every saved run from its saved results. Makes no Azure request. */
export function startCalibrationRegeneration(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<CalibrationRegenerationQueued> {
  return centerRequest('/api/calibration/regenerate', session, onSessionChange, { method: 'POST' })
}

export function getCalibrationRegeneration(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<CalibrationRegenerationStatus> {
  return centerRequest('/api/calibration/regeneration', session, onSessionChange, { cache: 'no-store', signal })
}

export async function getCalibrationRunPdf(
  id: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await centerFetch(`/api/calibration/runs/${encodeURIComponent(id)}/report.pdf`, session, onSessionChange, {
    headers: { Accept: 'application/pdf' },
    cache: 'no-store',
    signal,
  })
  return response.blob()
}

export function getAssessmentReport(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<AssessmentReport> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/report`, session, onSessionChange, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  })
}

export async function getCenterReportPdf(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<Blob> {
  const response = await centerFetch(`/assessments/${encodeURIComponent(assessmentId)}/report.pdf`, session, onSessionChange, {
    headers: { Accept: 'application/pdf' },
  })
  return response.blob()
}

/** Loads one saved recovery clip through the authenticated owner endpoint. */
export async function getRecoveryAudio(
  assessmentId: string,
  requestKey: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await centerFetch(
    `/assessments/${encodeURIComponent(assessmentId)}/results/recovery-audio/${encodeURIComponent(requestKey)}`,
    session,
    onSessionChange,
    { headers: { Accept: 'audio/wav' }, cache: 'no-store', signal },
  )
  return response.blob()
}

export function getAssessmentReportShare(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<ReportShareState> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/report-share`, session, onSessionChange, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  })
}

export function createAssessmentReportShare(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<ReportShareLink> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/report-share`, session, onSessionChange, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  })
}

export function revokeAssessmentReportShare(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<void> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/report-share`, session, onSessionChange, {
    method: 'DELETE',
    cache: 'no-store',
    signal,
  })
}

export function getAssessmentResultDetails(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  options: { readingIndex?: number; cursor?: string; includeUncertainties?: boolean; includeAzureWordResponses?: boolean; signal?: AbortSignal } = {},
): Promise<AssessmentResultDetails> {
  const query = new URLSearchParams({ limit: '50' })
  if (options.readingIndex !== undefined) query.set('reading_index', String(options.readingIndex))
  if (options.cursor) query.set('cursor', options.cursor)
  if (options.includeUncertainties) query.set('include_uncertainties', 'true')
  if (options.includeAzureWordResponses) query.set('include_azure_word_responses', 'true')
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/results?${query.toString()}`, session, onSessionChange, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: options.signal,
  })
}

/** Azure's saved raw reply to one short recovery clip. Reads saved data only; no Azure request. */
export function getRecoveryResponse(
  assessmentId: string,
  requestKey: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<RecoveryResponseView> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/results/recovery-response/${encodeURIComponent(requestKey)}`, session, onSessionChange, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  })
}

/** Checks saved clip context bounds without requesting or replaying audio. */
export function getRecoveryPreflight(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  options: { readingIndex?: number; signal?: AbortSignal } = {},
): Promise<RecoveryPreflightReport> {
  const query = new URLSearchParams()
  if (options.readingIndex !== undefined) query.set('reading_index', String(options.readingIndex))
  const queryString = query.toString()
  const suffix = queryString ? `?${queryString}` : ''
  return centerRequest(
    `/assessments/${encodeURIComponent(assessmentId)}/results/recovery-preflight${suffix}`,
    session,
    onSessionChange,
    { headers: { Accept: 'application/json' }, cache: 'no-store', signal: options.signal },
  )
}

/** Loads an authorized source clip for one target in the current saved report. */
export async function getRecoveryPreview(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  options: { readingIndex: number; itemId: number; targetOccurrenceId: string; reportGeneratedAt: string; signal?: AbortSignal },
): Promise<Blob> {
  const query = new URLSearchParams({
    reading_index: String(options.readingIndex),
    item_id: String(options.itemId),
    target_occurrence_id: options.targetOccurrenceId,
    report_generated_at: options.reportGeneratedAt,
  })
  const response = await centerFetch(
    `/assessments/${encodeURIComponent(assessmentId)}/results/recovery-preview?${query.toString()}`,
    session,
    onSessionChange,
    { headers: { Accept: 'audio/wav' }, cache: 'no-store', signal: options.signal },
  )
  return response.blob()
}

/** Revokes the refresh cookie on the server and clears it. Needs no access token. */
export async function revokeCenterSession(): Promise<void> {
  await jsonRequest<void>('/auth/logout', { method: 'POST', ...COOKIE_REQUEST })
}

export function getCenterProfile(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<CenterProfile> {
  return centerRequest('/me', session, onSessionChange)
}

export function getPassages(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<PassageChoice[]> {
  return centerRequest<components['schemas']['PassageChoicePage']>('/passages', session, onSessionChange).then(page => page.items)
}

export async function getAssessmentLinks(
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<AssessmentLink[]> {
  const links: AssessmentLink[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  do {
    const query = new URLSearchParams({ limit: '100' })
    if (cursor) query.set('cursor', cursor)
    const page = await centerRequest<components['schemas']['AssessmentLinkPage']>(`/assessment-links?${query.toString()}`, session, onSessionChange)
    links.push(...page.items)
    cursor = page.next_cursor || undefined
    if (cursor && seenCursors.has(cursor)) break
    if (cursor) seenCursors.add(cursor)
  } while (cursor)
  return links
}

export function getLinkAssessments(
  linkId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  cursor?: string,
  status?: 'COMPLETED',
): Promise<AssessmentPage> {
  const query = new URLSearchParams({ limit: '5' })
  if (cursor) query.set('cursor', cursor)
  if (status) query.set('status', status)
  return centerRequest(`/assessment-links/${encodeURIComponent(linkId)}/assessments?${query.toString()}`, session, onSessionChange)
}

export function rerunAssessment(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
  options: { rebuild_word_alignment?: boolean; passage_version?: string } = {},
): Promise<components['schemas']['Assessment']> {
  const query = new URLSearchParams()
  if (options.rebuild_word_alignment) query.set('rebuild_word_alignment', 'true')
  if (options.passage_version) query.set('passage_version', options.passage_version)
  const encodedQuery = query.toString()
  const suffix = encodedQuery ? `?${encodedQuery}` : ''
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/rerun${suffix}`, session, onSessionChange, {
    method: 'POST',
  })
}

/** Cuts a short clip for one finding, asks Azure, saves the reply and rebuilds the report. */
export function recoverFinding(
  assessmentId: string,
  finding: { reading_number: number; item_id: number; target_occurrence_id: string },
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<components['schemas']['Assessment']> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/recover-finding`, session, onSessionChange, {
    method: 'POST',
    body: JSON.stringify(finding),
  })
}

export function retryAssessment(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<components['schemas']['Assessment']> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}/retry`, session, onSessionChange, { method: 'POST' })
}

export function getLinkedAssessment(
  assessmentId: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<components['schemas']['LinkedAssessmentDetailResponse']> {
  return centerRequest(`/assessments/${encodeURIComponent(assessmentId)}`, session, onSessionChange, {
    cache: 'no-store',
  })
}

export function createAssessmentLink(
  input: CreateLinkRequest,
  idempotencyKey: string,
  session: CenterSession,
  onSessionChange: (session: CenterSession | null) => void,
): Promise<AssessmentLink> {
  return centerRequest('/assessment-links', session, onSessionChange, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(input),
  })
}
