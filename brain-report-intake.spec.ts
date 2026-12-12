import { describe, expect, it } from 'vitest'
import { parseBrainItemReport } from 'eigen-sdk/official'
import { websitePageReport } from './brain-report'

/**
 * The website's brain reports pass the intake's own validator (ported from the core's
 * modules/website-brain-report.spec.ts): the report schema is the SDK's brain-intake contract
 * (eigen-sdk/official brain-intake.ts parseBrainItemReport, which the core re-exports and validates
 * every report with, and behind the host's parseReport).
 */
describe('website → brain reports, as the intake reads them', () => {
  it('a published page is a valid upsert, a draft a valid delete', () => {
    const page = {
      id: '3b0a6f2e-8f7c-4d0e-9a51-1d2c3b4a5f60',
      slug: 'about',
      kind: 'page' as const,
      title: 'About',
      body: 'We build.',
      visibility: 'public' as const,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T11:00:00.000Z',
    }
    const upsert = websitePageReport(page)
    expect(upsert.op).toBe('upsert')
    expect(parseBrainItemReport(upsert)).toEqual(upsert)
    const draft = websitePageReport({ ...page, visibility: 'private' })
    expect(draft.op).toBe('delete')
    expect(parseBrainItemReport(draft)).toEqual(draft)
  })
})
