import { getAssessmentResultDetails, type CenterSession } from './admin-api'
import { mergeResultDetailsPage, type ResultDetailsWithRecoveryProgress } from './result-details-utils'

export const resultDetailsKey = (assessmentId: string) => ['result-details', assessmentId] as const

/** Loads every page of an assessment's findings (the sheet needs all of them to explain each row). */
export async function fetchAllResultDetails(
  assessmentId: string,
  session: CenterSession,
  updateSession: (session: CenterSession | null) => void,
  signal?: AbortSignal,
): Promise<ResultDetailsWithRecoveryProgress> {
  let data: ResultDetailsWithRecoveryProgress | null = null
  let cursor: string | undefined
  do {
    const page: ResultDetailsWithRecoveryProgress = await getAssessmentResultDetails(assessmentId, session, updateSession, {
      cursor, includeUncertainties: true, includeAzureWordResponses: !cursor, signal,
    })
    data = cursor ? mergeResultDetailsPage(data, page) : page
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  // Everything is loaded: no more pages to ask for.
  return { ...data, next_cursor: null }
}
