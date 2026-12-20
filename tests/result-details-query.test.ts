import { afterEach, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import type { CenterSession } from '../src/admin/admin-api'
import { fetchAllResultDetails, resultDetailsKey } from '../src/admin/result-details-query'

const session: CenterSession = { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600_000 }
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const finding = (target: string) => ({ reading_index: 1, item_id: 1, target_occurrence_id: target, reason: 'x', item_label: 'i' })
const page = (target: string, next: string | null) => ({
  assessment_id: 'a1', report_generated_at: 't1', readings: [], item_summaries: [], non_perfect_items: [],
  errors: [finding(target)], uncertainties: [], next_cursor: next,
})

function pagedServer() {
  const calls: Array<string | null> = []
  globalThis.fetch = (async (input) => {
    const cursor = new URL(String(input), 'http://localhost').searchParams.get('cursor')
    calls.push(cursor)
    return Response.json(cursor ? page('second', null) : page('first', 'next-page'))
  }) as typeof fetch
  return calls
}

test('follows every cursor and merges the pages into one result', async () => {
  const calls = pagedServer()
  const result = await fetchAllResultDetails('a1', session, () => {})
  expect(calls).toEqual([null, 'next-page'])
  expect(result.errors.map(error => error.target_occurrence_id).sort()).toEqual(['first', 'second'])
  expect(result.next_cursor).toBeNull()
})

test('a second read inside the stale window comes from the cache; invalidating refetches', async () => {
  const calls = pagedServer()
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } })
  const read = () => client.fetchQuery({ queryKey: resultDetailsKey('a1'), queryFn: () => fetchAllResultDetails('a1', session, () => {}) })

  await read()
  expect(calls).toHaveLength(2)
  await read()
  expect(calls).toHaveLength(2) // reopened the page: no new requests

  await client.invalidateQueries({ queryKey: ['result-details', 'a1'], refetchType: 'none' })
  await read()
  expect(calls).toHaveLength(4) // a rerun invalidated it: fetched again
})
