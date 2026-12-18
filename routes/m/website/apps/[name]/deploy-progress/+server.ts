import { json } from '@sveltejs/kit'
import type { RequestHandler } from 'eigen-sdk/official/ui/types'
import { requireAdmin } from '../../../../../../page-auth'
import { pageRefusal as refusalReport, readerLocale } from 'eigen-sdk/official'
import { websiteMessages as m } from '../../../../../../messages'
import { appErrorReport, logAppFailure } from '../../../../../../apps/app-errors'
import { deployJobs } from '../../../../../../apps/deploy-jobs'
import { jobProgress } from '../../../../../../apps/deploy-runner'

/** GET ?job=<id>: where a background deploy is (stage, log, plain cause). The page polls this. */
export const GET: RequestHandler = async (event) => {
  const user = await requireAdmin(event)
  const locale = await readerLocale(event)
  const job = deployJobs.get(event.url.searchParams.get('job') ?? '')
  if (!job || job.name !== event.params.name) {
    return json(
      refusalReport(
        m.t('website_err_job_gone', locale),
        {
          attempted: `Following the deploy of ${event.params.name}`,
          cause: `No deploy job ${event.url.searchParams.get('job') ?? '(none)'} for ${event.params.name} in this process.`,
          nextSteps: [
            'Deploy jobs live in process memory (modules/website/apps/deploy-jobs.ts): a restart or the other blue/green unit loses them. Read the last attempt with `ee tool run website.app_deploy_status`.',
          ],
        },
      ),
      { status: 404 },
    )
  }
  try {
    return json(await jobProgress(user, job))
  } catch (err) {
    logAppFailure('website.app_deploy_status', err)
    return json(
      appErrorReport(err, {
        locale,
        attempted: `Following the deploy of ${job.name}`,
        tool: 'website.app_deploy_status',
        input: { name: job.name, after: job.startedAt.toISOString() },
      }),
      { status: 502 },
    )
  }
}
