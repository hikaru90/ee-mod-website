import { error, redirect } from '@sveltejs/kit'
import { githubAppOf, readerLocale } from 'eigen-sdk/official'
import { websiteMessages as m } from '../../../../../messages'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { websiteContext } from '../../../../../context'
import { defaultGitHubStore } from '../../../../../github/store'
import { requireAdmin } from '../../../../../page-auth'

/**
 * GitHub App setup URL: after the owner installs the app, GitHub sends them here
 * with the installation id. Confirm with GitHub (using the app's own JWT) that
 * the installation belongs to THIS app before recording it.
 */
export const GET: RequestHandler = async (event) => {
  await requireAdmin(event)
  const raw = event.url.searchParams.get('installation_id')
  const installationId = raw && /^\d{1,20}$/.test(raw) ? Number(raw) : null
  if (!installationId) error(400, m.t('website_err_gh_no_installation_id', await readerLocale(event)))

  const store = defaultGitHubStore()
  const conn = await store.connection()
  if (!conn) error(409, m.t('website_err_gh_start_from_settings', await readerLocale(event)))
  const creds = await store.credentials()
  await githubAppOf(websiteContext()).api().installation(conn.appId, creds.privateKeyPem, installationId)
  await store.setInstallation(installationId)
  throw redirect(303, '/m/website/github')
}
