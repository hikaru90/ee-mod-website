import { githubAppOf } from 'eigen-sdk/official'
import { websiteContext } from '../context'
import { defaultGitHubStore } from '../github/store'
import { AppUserError } from './contract'

/** A fresh GitHub App installation token for one ee call (fetch or push), never stored. */
export async function liveMintToken(installationId: number): Promise<string> {
  const github = defaultGitHubStore()
  const conn = await github.connection()
  if (!conn) throw new AppUserError('GitHub is not connected any more — reconnect it under Website → GitHub.')
  const creds = await github.credentials()
  return githubAppOf(websiteContext()).api().installationToken(conn.appId, creds.privateKeyPem, installationId)
}
