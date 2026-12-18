import { pageHost, toolErrorCode, toolErrorDetails, type Locale, type PageErrorReport } from 'eigen-sdk/official'
import { localizeError, renderText, text, type Text } from '../text'
import { AppUserError } from './contract'

/**
 * The website/apps pages' error sentences (moved here from the core's owner-run.ts with the module,
 * plan/phase-module-releases.md §10): the owner's plain sentence per failure, and the agent report.
 * The owner's click itself runs through the SDK's `pageActions().runAsClick` (live.ts ownerRun).
 */

const APP_NAME = text('website_hint_app_name')
const DOMAIN = text('website_hint_domain')
const ENV_NAME = text('website_hint_env_name')

/** Per tool, the owner's sentence for each rejected field (keyed by the input's top-level key). */
const FIELD_HINTS: Record<string, Record<string, Text>> = {
  'website.app_deploy': {
    name: APP_NAME,
    repo: text('website_hint_repo'),
    branch: text('website_hint_branch'),
    host: DOMAIN,
    hosts: text('website_hint_hosts'),
    contract: text('website_hint_contract'),
  },
  'website.app_domain_set': { name: APP_NAME, host: DOMAIN },
  'website.app_env_set': {
    name: APP_NAME,
    key: ENV_NAME,
    value: text('website_hint_env_value'),
  },
  'substrate.secret_set': { name: ENV_NAME, value: text('website_hint_secret_value') },
}

/** The first rejected field, named — never "some of what was entered" when the field is known. */
function invalidInputMessage(err: unknown, locale: Locale): string {
  const details = toolErrorDetails(err)
  const tool = details?.tool
  const issues = details?.issues
  const first = Array.isArray(issues) ? (issues[0] as { path?: unknown }) : null
  const key = typeof first?.path === 'string' ? first.path.split('.')[0]! : null
  const hint = typeof tool === 'string' && key ? FIELD_HINTS[tool]?.[key] : undefined
  return renderText(hint ?? text('website_hint_invalid'), locale)
}

/** The build form's fields, each with the owner's sentence when it is refused (contractFormSchema). */
const CONTRACT_HINTS: Record<string, Text> = {
  nodeVersion: text('website_hint_node_version'),
  health: text('website_hint_health'),
  portEnv: text('website_hint_port_env'),
  staticDir: text('website_hint_static_dir'),
}

/** A refused build form's first issue, as the owner's sentence for that field (by its path). */
export function contractIssueMessage(issue: { path: PropertyKey[] } | undefined, locale: Locale): string {
  const field = issue ? String(issue.path[0] ?? '') : ''
  return renderText(CONTRACT_HINTS[field] ?? text('website_hint_contract'), locale)
}

/** code ↔ harness ↔ user: a plain sentence for the page, in the reader's language; details go to the server log. */
export function plainAppMessage(err: unknown, locale: Locale): string {
  localizeError(err, locale)
  if (err instanceof AppUserError) return err.message
  const code = toolErrorCode(err)
  if (code === 'permission_denied') return renderText(text('website_err_admin_only'), locale)
  if (code === 'invalid_input') return invalidInputMessage(err, locale)
  if (code === 'approval_required') return renderText(text('website_err_awaiting_approval'), locale)
  return renderText(text('website_err_deploy_generic'), locale)
}

/**
 * The one error shape for a website/apps failure: `plainAppMessage`'s sentence
 * (in `locale`, the reader's) for the owner plus the agent report (tool, redacted input, code, details).
 */
export function appErrorReport(
  err: unknown,
  ctx: { attempted: string; tool: string; input?: unknown; locale: Locale },
): PageErrorReport {
  const { locale, ...report } = ctx
  return pageHost().errorReport(err, { ...report, plain: (e) => plainAppMessage(e, locale) })
}

export function logAppFailure(tool: string, err: unknown): void {
  const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : ''
  console.error(
    `[website/apps] ${tool} failed: ${err instanceof Error ? err.message : String(err)}${cause}`,
  )
}
