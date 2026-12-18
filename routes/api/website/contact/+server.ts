import { error, json } from '@sveltejs/kit'
import { z } from 'zod'
import { readerLocale } from 'eigen-sdk/official'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { websiteMessages as m } from '../../../../messages'
import { handleContactSubmit, liveContactEmit } from '../../../../contact'
import { websiteContext } from '../../../../context'
import { defaultWebsiteStore } from '../../../../store'

/** The core's API error body (`{ error }`, src/lib/server/http/api-error.ts). */
const jsonError = (message: string, status: number): Response => json({ error: message }, { status })

export const GET: RequestHandler = async (event) => {
  error(405, m.t('website_err_method_not_allowed', await readerLocale(event)))
}

export const POST: RequestHandler = async (event) => {
  let body: unknown
  try {
    body = await event.request.json()
  } catch {
    return jsonError(m.t('website_err_contact_invalid_json', await readerLocale(event)), 400)
  }

  try {
    // Fails loud (500) when the module is not loaded — no silent degradation.
    const result = await handleContactSubmit(body, {
      store: defaultWebsiteStore(),
      emit: liveContactEmit(websiteContext()),
    })
    return json({ id: result.id }, { status: 201 })
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issue = err.issues[0]
      const field = issue?.path.join('.')
      const locale = await readerLocale(event)
      return jsonError(
        field ? m.t('website_err_contact_field', locale, { field }) : m.t('website_err_contact_invalid_body', locale),
        400,
      )
    }
    throw err
  }
}
