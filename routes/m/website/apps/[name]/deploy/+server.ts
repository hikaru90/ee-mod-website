import { json } from '@sveltejs/kit'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { requireAdmin } from '../../../../../../page-auth'
import type { AppContract } from '../../../../../../apps/contract'
import { pageRefusal as refusalReport, readerLocale } from 'eigen-sdk/official'
import { websiteMessages as m } from '../../../../../../messages'
import { ownerRun } from '../../../../../../live'
import { appErrorReport, logAppFailure } from '../../../../../../apps/app-errors'
import { formFromContract } from '../../../../../../apps/contract'
import { startOwnerDeploy } from '../../../../../../apps/deploy-runner'
import { contractChangesSchema } from '../../../../../../apps/diagnose'

/**
 * POST: redeploy this app in the background → { jobId }. With `changes`
 * (the AI's suggested contract changes, accepted by the owner's click), they
 * are applied onto the stored build contract first.
 */
export const POST: RequestHandler = async (event) => {
  const user = await requireAdmin(event)
  const locale = await readerLocale(event)
  const name = event.params.name
  const body = (await event.request.json().catch(() => ({}))) as { changes?: unknown }
  let input: { name: string; contract?: ReturnType<typeof formFromContract> } = { name }
  if (body.changes !== undefined) {
    const changes = contractChangesSchema.safeParse(body.changes)
    if (!changes.success)
      return json(
        refusalReport(m.t('website_err_changes_invalid', locale), {
          attempted: `Redeploying ${name} with the AI's build changes`,
          input: { changes: body.changes },
          cause: changes.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          nextSteps: [
            'The suggested changes failed contractChangesSchema (modules/website/apps/diagnose.ts): the diagnosis produced, or the page sent, a field the schema refuses.',
          ],
        }),
        { status: 400 },
      )
    try {
      const app = await ownerRun<{ contractSource: 'repo' | 'form'; contract: AppContract | null }>(
        user,
        'website.app_get',
        { name },
      )
      if (app.contractSource === 'repo' || !app.contract) {
        return json(
          refusalReport(
            m.t('website_err_changes_in_repo', locale),
            {
              attempted: `Redeploying ${name} with the AI's build changes`,
              tool: 'website.app_get',
              input: { name },
              nextSteps: [
                `The app's build contract comes from ee.json in its repository: make the change there and push, then redeploy.`,
              ],
            },
          ),
          { status: 409 },
        )
      }
      input = { name, contract: { ...formFromContract(app.contract), ...changes.data } }
    } catch (err) {
      logAppFailure('website.app_get', err)
      return json(
        appErrorReport(err, {
          locale,
          attempted: `Reading ${name} before redeploying it`,
          tool: 'website.app_get',
          input: { name },
        }),
        { status: 400 },
      )
    }
  }
  const job = startOwnerDeploy(user, input, locale)
  return json({ jobId: job.id })
}
