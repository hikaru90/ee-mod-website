import { describe, expect, it } from 'vitest'
import type { ToolContext } from 'eigen-sdk/official'
import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'
import { AppUserError } from './apps/contract'
import { InMemoryServiceStore } from './apps/store'
import { createUsageTools } from './apps/usage-tools'
import { localizedTools } from './tool-locale'

const as = (id: string): ToolContext => ({ principal: { id, kind: 'human', roles: ['admin'] }, requestId: 'r' })

describe('server text in the reader’s language (coreApi 1.12.0)', () => {
  const [tool] = localizedTools(createUsageTools({ usage: async () => Promise.reject(new Error('unused')), services: new InMemoryServiceStore() }))

  it('refuses in the caller’s own language: German for a German reader', async () => {
    bindTestReaderLocale('en', { people: { ana: 'de' }, company: 'de' })
    try {
      const refused = tool.handler(as('ana'), { name: 'shop' })
      await expect(refused).rejects.toThrow(AppUserError)
      await expect(refused).rejects.toThrow('Es gibt keine App namens shop.')
    } finally {
      bindTestReaderLocale('en')
    }
  })

  it('and in English for an English reader', async () => {
    await expect(tool.handler(as('ben'), { name: 'shop' })).rejects.toThrow('There is no app called shop.')
  })
})
