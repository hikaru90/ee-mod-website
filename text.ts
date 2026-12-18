import type { Locale } from 'eigen-sdk/official'
import { websiteMessages } from './messages'

/**
 * Server text in the reader's language (coreApi 1.12.0). Domain code deep in the module throws without
 * knowing who reads the error, so an error carries a catalog key + params (`Text`); its `message` is the
 * English sentence from the start (logs and English specs read it as before), and the boundary that knows
 * the reader (a tool call's wrapper, a route) rewrites it with `localizeError`. A param may itself be a
 * `Text` (a translated part such as "the start command").
 */

export type WebsiteKey = (typeof websiteMessages.keys)[number]
export type TextParam = string | number | Text
export type Text = { key: WebsiteKey; params?: Record<string, TextParam> }

export const text = (key: WebsiteKey, params?: Record<string, TextParam>): Text => (params ? { key, params } : { key })

export function renderText(t: Text, locale: Locale): string {
  const params = t.params
    ? Object.fromEntries(
        Object.entries(t.params).map(([k, v]) => [k, typeof v === 'object' ? renderText(v, locale) : v]),
      )
    : undefined
  return websiteMessages.t(t.key, locale, params)
}

const texts = new WeakMap<Error, Text>()

/** Marks an error's message as `t`: the message is English now and `localizeError` translates it. */
export function keyed<E extends Error>(err: E, t: Text): E {
  texts.set(err, t)
  err.message = renderText(t, 'en')
  return err
}

/** The error's text, if it carries one. */
export const textOf = (err: unknown): Text | undefined => (err instanceof Error ? texts.get(err) : undefined)

/** Rewrites a keyed error's message in `locale` (unkeyed errors stay as they are). */
export function localizeError(err: unknown, locale: Locale): void {
  const t = textOf(err)
  if (t && err instanceof Error) err.message = renderText(t, locale)
}
