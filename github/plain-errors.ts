import { pageHost, toolErrorCode, type GitHubApiFailure, type Locale, type PageErrorReport } from 'eigen-sdk/official'
import { keyed, localizeError, renderText, text, type Text, type TextParam } from '../text'
import type { GitHubApiFailureOf } from '../live'

/**
 * code ↔ harness ↔ user for the GitHub App flow (moved here from the core's
 * src/lib/server/github/plain-errors.ts with website on the SDK): the owner (and the agent relaying
 * to them) gets a plain sentence, never GitHub's raw API error. The original error stays attached
 * as `cause` for logs and the audit trail. A GitHub API failure is read structurally through
 * ctx.github.app (`apiFailureOf`): the host's error class is not shared with the module bundle.
 */
export class GitHubUserError extends Error {
  /** A catalog text (translated at the boundary, text.ts), or a sentence that is already final. */
  constructor(message: string | Text, options?: { cause?: unknown }) {
    super(typeof message === 'string' ? message : '', options)
    this.name = 'GitHubUserError'
    if (typeof message !== 'string') keyed(this, message)
  }
}

function hhmmUtc(d: Date): string {
  return `${d.toISOString().slice(11, 16)} UTC`
}

/** Plain words for a GitHub API failure, by HTTP status (structured, not text-matched). */
export function githubApiText(err: GitHubApiFailure, what: TextParam): Text {
  if (err.rateLimited && err.rateLimitReset)
    return text('website_err_gh_rate_limited', { until: hhmmUtc(err.rateLimitReset) })
  if (err.status === 401) return text('website_err_gh_credentials')
  if (err.status === 403) return text('website_err_gh_forbidden', { what })
  if (err.status === 404) return text('website_err_gh_not_found', { what })
  if (err.status >= 500) return text('website_err_gh_down')
  return text('website_err_gh_other', { what })
}

/** `githubApiText` in `locale`. */
export const plainGitHubApiMessage = (err: GitHubApiFailure, what: TextParam, locale: Locale): string =>
  renderText(githubApiText(err, what), locale)

/** Wraps a GitHub API failure into a GitHubUserError; everything else is rethrown untouched. */
export function asUserError(failureOf: GitHubApiFailureOf, err: unknown, what: TextParam): never {
  const failure = failureOf(err)
  if (failure) throw new GitHubUserError(githubApiText(failure, what), { cause: err })
  throw err
}

/** The message a UI shows for a failed GitHub action, in the reader's language. */
export function plainMessage(failureOf: GitHubApiFailureOf, err: unknown, locale: Locale): string {
  localizeError(err, locale)
  if (err instanceof GitHubUserError) return err.message
  const failure = failureOf(err)
  if (failure) return plainGitHubApiMessage(failure, text('website_err_gh_that'), locale)
  const code = toolErrorCode(err)
  if (code === 'permission_denied') return renderText(text('website_err_admin_only'), locale)
  if (code === 'invalid_input') return renderText(text('website_hint_invalid'), locale)
  if (code === 'approval_required') return renderText(text('website_err_awaiting_approval'), locale)
  return renderText(text('website_err_gh_generic'), locale)
}

export function githubErrorReport(
  failureOf: GitHubApiFailureOf,
  err: unknown,
  ctx: { attempted: string; tool?: string; input?: unknown; locale: Locale },
): PageErrorReport {
  const { locale, ...report } = ctx
  return pageHost().errorReport(err, {
    ...report,
    plain: (e) => plainMessage(failureOf, e, locale),
    ...(failureOf(err)
      ? {
          nextSteps: [
            'GitHub refused or failed the call; `details.status` / `details.kind` says how. Check the GitHub App installation or token access for the repo before changing code.',
          ],
        }
      : {}),
  })
}
