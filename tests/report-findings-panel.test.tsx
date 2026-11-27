import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { AssessmentResultDetailsPanel } from '../src/admin/AssessmentResultDetails'

test('report findings panel opens with a combined matrix loading state', () => {
  const html = renderToStaticMarkup(<AssessmentResultDetailsPanel assessmentId="assessment/id" learnerReference="Learner"
    session={{ accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 60_000 }}
    updateSession={() => {}} />)
  expect(html).toContain('Report findings · Learner')
  expect(html).toContain('Review saved bands, checklist evidence, and detector findings for each reading')
  expect(html).toContain('aria-label="Refresh report findings and recovery status"')
  expect(html).toContain('Refreshing…')
  expect(html).not.toContain('Check saved clip context')
  expect(html).toContain('Checklist coverage by reading')
  expect(html).not.toContain('admin-detector-findings')
  expect(html).toContain('Loading result details…')
})
