import type { DeployProgress } from '../../../../../apps/deploy-jobs'
import type { DeployStatus, ServiceView } from '../../../../../apps/tools'
import { error, fail, redirect } from '@sveltejs/kit'
import { pageRefusal as refusalReport, readerLocale, type EeStatusView as EeStatus, type PageErrorReport as ErrorReport } from 'eigen-sdk/official'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { addressesShowing } from '../../../../../addresses'
import { ownerRun } from '../../../../../live'
import { requireAdmin } from '../../../../../page-auth'
import { appErrorReport, contractIssueMessage, logAppFailure, plainAppMessage } from '../../../../../apps/app-errors'
import { websiteMessages as m } from '../../../../../messages'
import {
  contractFormSchema,
  type AppContract,
  type Catalog,
} from '../../../../../apps/contract'
import { lastAttempt, startOwnerDeploy } from '../../../../../apps/deploy-runner'
import { contractFields, formContract } from '../form'
import { loadUsage } from './usage'

/**
 * /m/website/apps/[name]: one app — Redeploy (in the background, followed
 * through deploy-progress; it replays the saved build settings), its addresses
 * with their status (shown and linked: domains are edited only in Settings ›
 * Domains, plan/domains-one-claim.md D5), build settings, env variables (names
 * only; values stored sealed by ee), secrets (write-only via
 * substrate.secret_set), deploy history, recent logs.
 */

export type AppDetail = ServiceView & {
  env: string[]
  domains: string[]
  contractSource: 'repo' | 'form'
  contract: AppContract | null
  catalog: Catalog
  /** "Allow this app to send email": a mail-only key sealed into the app as EE_API_KEY. */
  mail: { enabled: boolean }
  history: Array<{ time: string; type: string; message: string }>
}

/** substrate.status: the server state, or the explicit "not managed by ee". */
type SubstrateView = ({ managed: true } & EeStatus) | { managed: false; reason: string }

export const load = (async (event) => {
  const user = await requireAdmin(event)
    const locale = await readerLocale(event)
  const name = event.params.name
  let app: AppDetail
  try {
    app = await ownerRun<AppDetail>(user, 'website.app_get', { name })
  } catch (err) {
    logAppFailure('website.app_get', err)
    error(404, {
      message: plainAppMessage(err, locale),
      agent: appErrorReport(err, {
          locale,
        attempted: `Opening the app ${name}`,
        tool: 'website.app_get',
        input: { name },
      }).agent,
    })
  }
  let logs: string[] = []
  let logsError: ErrorReport | null = null
  try {
    logs = (await ownerRun<{ lines: string[] }>(user, 'website.app_logs', { name })).lines
  } catch (err) {
    logsError = appErrorReport(err, {
          locale,
      attempted: `Reading the logs of ${name}`,
      tool: 'website.app_logs',
      input: { name },
    })
  }
  // The last attempt (stage, plain cause, log): a failure stays visible with "Ask AI" after a reload.
  let lastDeploy: DeployProgress | null = null
  try {
    lastDeploy = lastAttempt(
      name,
      await ownerRun<DeployStatus>(user, 'website.app_deploy_status', { name }),
      locale,
    )
  } catch (err) {
    logAppFailure('website.app_deploy_status', err)
  }
  // Secret names for this workload (declared + set), from the substrate read —
  // values are write-only and never come back.
  const substrate = await ownerRun<SubstrateView>(user, 'substrate.status', {})
  const workload = substrate.managed ? substrate.workloads.find((w) => w.name === name) : undefined
  const secretNames = workload
    ? [...new Set([...workload.declaredSecrets, ...workload.secrets])].sort()
    : []
  const { addresses, addressesError } = await addressesShowing(
    user,
    locale,
    `the app ${name}`,
    (shows) => shows.kind === 'app' && shows.app === name,
  )
  return {
    app,
    addresses,
    addressesError,
    logs,
    logsError,
    ...(await loadUsage(user, name, locale)),
    lastDeploy,
    nodeVersions: app.catalog.runtimes.node,
    contractFields: contractFields(app.contract),
    secretNames,
    managed: substrate.managed,
    // The how-to the app's coding agent reads; pinned from the app repo's AGENTS.md.
    howtoUrl: `${event.url.origin}/docs/send-mail.md`,
  }
}) satisfies PageServerLoad

const field = (f: FormData, name: string) => String(f.get(name) ?? '').trim()

export const actions = {
  deploy: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    // The build form, when the owner opened it to edit the contract for this redeploy.
    const contract = formContract(await event.request.formData())
    if (contract) {
      const checked = contractFormSchema.safeParse(contract)
      if (!checked.success) {
        return fail(400, {
          action: 'deploy' as const,
          ...refusalReport(contractIssueMessage(checked.error.issues[0], locale), {
            attempted: `Redeploying ${event.params.name} with an edited build form`,
            input: { contract },
            cause: checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
            nextSteps: [
              'The build form was refused by contractFormSchema (modules/website/apps/contract.ts) before anything ran; the cause lists each field.',
            ],
          }),
        })
      }
    }
    // In the background: the page follows the job (stage + live log) from the submit handler.
    const job = startOwnerDeploy(
      user,
      {
        name: event.params.name,
        ...(contract ? { contract } : {}),
      },
      locale,
    )
    return { action: 'deploy' as const, jobId: job.id, name: event.params.name }
  },
  env: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    const f = await event.request.formData()
    const key = field(f, 'key')
    try {
      const out = await ownerRun<{ applied: boolean }>(user, 'website.app_env_set', {
        name: event.params.name,
        key,
        value: String(f.get('value') ?? ''),
      })
      return {
        action: 'env' as const,
        ok: true,
        message: out.applied
          ? m.t('website_ok_env_saved', locale, { key })
          : m.t('website_ok_env_saved_unclean', locale, { key }),
      }
    } catch (err) {
      logAppFailure('website.app_env_set', err)
      return fail(400, {
        action: 'env' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Saving the variable ${key} for ${event.params.name}`,
          tool: 'website.app_env_set',
          input: { name: event.params.name, key, value: String(f.get('value') ?? '') },
        }),
      })
    }
  },
  envReveal: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    const key = field(await event.request.formData(), 'key')
    try {
      const out = await ownerRun<{ value: string }>(user, 'website.app_env_reveal', {
        name: event.params.name,
        key,
      })
      return { action: 'envReveal' as const, ok: true, key, value: out.value }
    } catch (err) {
      logAppFailure('website.app_env_reveal', err)
      return fail(400, {
        action: 'envReveal' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Showing the variable ${key} of ${event.params.name}`,
          tool: 'website.app_env_reveal',
          input: { name: event.params.name, key },
        }),
      })
    }
  },
  envDelete: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    const key = field(await event.request.formData(), 'key')
    try {
      const out = await ownerRun<{ applied: boolean }>(user, 'website.app_env_delete', {
        name: event.params.name,
        key,
      })
      return {
        action: 'envDelete' as const,
        ok: true,
        message: out.applied
          ? m.t('website_ok_env_deleted', locale, { key })
          : m.t('website_ok_env_deleted_unclean', locale, { key }),
      }
    } catch (err) {
      logAppFailure('website.app_env_delete', err)
      return fail(400, {
        action: 'envDelete' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Deleting the variable ${key} of ${event.params.name}`,
          tool: 'website.app_env_delete',
          input: { name: event.params.name, key },
        }),
      })
    }
  },
  secretSet: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    const f = await event.request.formData()
    const name = field(f, 'name')
    try {
      await ownerRun(user, 'substrate.secret_set', {
        workload: event.params.name,
        name,
        value: String(f.get('value') ?? ''),
      })
      return {
        action: 'secretSet' as const,
        ok: true,
        message: m.t('website_ok_secret_saved', locale, { name }),
      }
    } catch (err) {
      logAppFailure('substrate.secret_set', err)
      return fail(400, {
        action: 'secretSet' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Saving the secret ${name} for ${event.params.name}`,
          tool: 'substrate.secret_set',
          input: { workload: event.params.name, name, value: String(f.get('value') ?? '') },
        }),
      })
    }
  },
  remove: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    try {
      await ownerRun(user, 'website.app_remove', { name: event.params.name })
    } catch (err) {
      logAppFailure('website.app_remove', err)
      return fail(400, {
        action: 'remove' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Removing the app ${event.params.name}`,
          tool: 'website.app_remove',
          input: { name: event.params.name },
        }),
      })
    }
    redirect(303, '/m/website')
  },
  mailEnable: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    try {
      const out = await ownerRun<{ applied: boolean }>(user, 'website.app_mail_enable', {
        name: event.params.name,
      })
      return {
        action: 'mailEnable' as const,
        ok: true,
        message: out.applied ? m.t('website_ok_mail_on', locale) : m.t('website_ok_mail_on_unclean', locale),
      }
    } catch (err) {
      logAppFailure('website.app_mail_enable', err)
      return fail(400, {
        action: 'mailEnable' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Allowing ${event.params.name} to send email`,
          tool: 'website.app_mail_enable',
          input: { name: event.params.name },
        }),
      })
    }
  },
  mailDisable: async (event) => {
    const user = await requireAdmin(event)
    const locale = await readerLocale(event)
    try {
      await ownerRun(user, 'website.app_mail_disable', { name: event.params.name })
      return {
        action: 'mailDisable' as const,
        ok: true,
        message: m.t('website_ok_mail_off', locale),
      }
    } catch (err) {
      logAppFailure('website.app_mail_disable', err)
      return fail(400, {
        action: 'mailDisable' as const,
        ...appErrorReport(err, {
          locale,
          attempted: `Stopping ${event.params.name} from sending email`,
          tool: 'website.app_mail_disable',
          input: { name: event.params.name },
        }),
      })
    }
  },
} satisfies Actions
