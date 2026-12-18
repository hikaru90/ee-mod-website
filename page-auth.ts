import { error, redirect } from '@sveltejs/kit'
import { pageHost, readerLocale } from 'eigen-sdk/official'
import { websiteMessages } from './messages'
import type { ModuleRequestEvent } from 'eigen-sdk/official/ui/types'

/**
 * Who may see the website's pages (the core's requireAdmin / isUserAdmin, through the SDK page host):
 * signed out → /login; signed in but not the owner or an admin → 403.
 */
type User = ModuleRequestEvent['locals']['user']

export async function requireAdmin(event: Pick<ModuleRequestEvent, 'locals' | 'request'>): Promise<NonNullable<User>> {
  const user = event.locals.user
  if (!user) throw redirect(302, '/login')
  if (!(await isAdmin(user.id))) error(403, websiteMessages.t('website_err_forbidden', await readerLocale(event)))
  return user
}

/** Owner or admin of this company (a non-member is neither). */
export async function isAdmin(userId: string): Promise<boolean> {
  return (await pageHost().member(userId))?.admin === true
}
