import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  directoryOf,
  SOURCE_PROBLEM,
  toolRefusal,
  type EeFailure,
  type ModuleEe,
  type ToolContext,
  type ToolDescriptor,
} from 'eigen-sdk/official'
import { websiteContext } from '../context'
import {
  defaultConnectedRepoStore,
  type ConnectedRepo,
  type ConnectedRepoStore,
} from '../github/repos-store'
import { defaultGitHubStore } from '../github/store'
import { liveEe, liveEeFailureOf, type EeFailureOf } from '../live'
import { WEBSITE_MODULE_ID } from '../manifest'
import { AppUserError } from './contract'
import { fetchInputFor, mirrorName, type FetchInput } from './fetch-auth'
import { liveMintToken } from './mint-token'
import { defaultServiceStore, type ServiceStore } from './store'
import { deployer } from './tools'

/**
 * An app's repo, read and written through ee's mirror (the SEO module's "Apply", plan contract
 * 2026-12-14): find exact texts, read a file, commit a change, and check that ee may write at all.
 * Every call resolves the app → its connected repo (website_services + github_connected_repos) and
 * fetches the branch head first (the mirror the deploys use), so each answer is about the branch's
 * current head. A commit is pushed with the credential the fetch uses (the deploy key ee holds, or the
 * GitHub App's installation token) and never deploys: the caller runs website.app_deploy.
 */

export const SOURCE_TOOLS = {
  find: 'website.app_source_find',
  read: 'website.app_source_read',
  commit: 'website.app_source_commit',
  writeCheck: 'website.app_source_write_check',
} as const

/** The largest file the source tools read or compare (ee's GET /v1/sources/file `max`). */
export const SOURCE_READ_MAX_BYTES = 512 * 1024

/** The commit's own author: eigenEnterprise at this server's console host. */
export const COMMIT_AUTHOR_NAME = 'eigenEnterprise'

/** ee's verbs the source tools use; a seam so tests fake ee without a socket. */
export type SourceEe = Pick<ModuleEe, 'status' | 'fetchSource' | 'grepSource' | 'sourceFile' | 'commitSource' | 'checkSourceWrite'>

export type Person = { name: string; email: string }

export type SourceToolDeps = {
  ee?: SourceEe
  repos?: ConnectedRepoStore
  services?: ServiceStore
  /** A fresh GitHub App installation token (never stored). */
  mintToken?: (installationId: number) => Promise<string>
  eeFailureOf?: EeFailureOf
  /** A member's name and sign-in address (ctx.directory); null when there is no such person. */
  person?: (userId: string) => Promise<Person | null>
  /** The company's GitHub App (its permissions page is the fix for an App without write access); null = none connected. */
  githubApp?: () => Promise<{ appSlug: string } | null>
}

const NAME = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,30}$/, 'app name: lowercase letters, digits, dashes (2–31)')
const PATH = z.string().min(1).max(400)
/** git grep is line-based: one line of text. */
const TEXT = z.string().min(3).max(300).regex(/^[^\r\n]+$/, 'one line of text')
const REV = z.string().regex(/^[0-9a-f]{40}$/)

const findInput = z.object({ app: NAME, texts: z.array(TEXT).min(1).max(10) }).strict()
const readInput = z.object({ app: NAME, path: PATH }).strict()
const commitInput = z
  .object({
    app: NAME,
    message: z.string().min(1).max(200),
    changes: z
      .array(z.object({ path: PATH, before: z.string().nullable(), after: z.string() }).strict())
      .min(1)
      .max(10),
  })
  .strict()
const writeCheckInput = z.object({ app: NAME }).strict()

const repoHead = { app: z.string(), repo: z.string(), branch: z.string() }
const findOutput = z.object({
  ...repoHead,
  rev: REV,
  files: z.array(z.object({ path: z.string(), matches: z.array(z.string()) })),
})
const readOutput = z.object({
  ...repoHead,
  rev: REV,
  path: z.string(),
  content: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
const commitOutput = z.object({ ...repoHead, parent: REV, commit: REV, url: z.string() })
const writeCheckOutput = z.object({
  ...repoHead,
  canWrite: z.boolean(),
  reason: z.string().nullable(),
  fixUrl: z.string().nullable(),
})

export type SourceFindResult = z.infer<typeof findOutput>
export type SourceReadResult = z.infer<typeof readOutput>
export type SourceCommitResult = z.infer<typeof commitOutput>
export type SourceWriteCheckResult = z.infer<typeof writeCheckOutput>

export const EE_UNAVAILABLE_SOURCE =
  "Reading and changing an app's repo needs the server's deploy agent (ee). This copy of Eigen Enterprise isn't running on a server set up with ee."

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const keysUrl = (repo: string) => `https://github.com/${repo}/settings/keys`
const appPermissionsUrl = (slug: string) => `https://github.com/settings/apps/${slug}/permissions`
/** Angle brackets and line breaks would break the commit's trailer line. */
const trailerSafe = (s: string) => s.replace(/[<>\r\n\0]/g, '').trim()

/** Why ee may not write to the repo, in plain words, and the GitHub page that fixes it. */
type WriteFix = { reason: string; fixUrl: string | null }

const liveGitHubApp = async () => {
  const conn = await defaultGitHubStore().connection()
  return conn ? { appSlug: conn.appSlug } : null
}

const livePerson = async (userId: string): Promise<Person | null> => {
  const member = (await directoryOf(websiteContext()).members()).find((m) => m.id === userId && m.kind === 'human')
  return member ? { name: member.name, email: member.email } : null
}

export function createSourceTools(deps: SourceToolDeps = {}): ToolDescriptor[] {
  const ee: SourceEe = deps.ee ?? liveEe()
  const repos = deps.repos ?? defaultConnectedRepoStore()
  const services = deps.services ?? defaultServiceStore()
  const mintToken = deps.mintToken ?? liveMintToken
  const failureOf = deps.eeFailureOf ?? liveEeFailureOf
  const person = deps.person ?? livePerson
  const githubApp = deps.githubApp ?? liveGitHubApp

  /** ee's failures: not running under ee is `not_configured`; anything else a plain sentence (original as `cause`). */
  function eeError(what: string, err: unknown): never {
    if (err instanceof AppUserError || (err instanceof Error && err.name === 'KernelError')) throw err
    const failure = failureOf(err)
    if (failure?.kind === 'unavailable') throw toolRefusal('not_configured', EE_UNAVAILABLE_SOURCE)
    if (failure?.kind === 'server') {
      console.error(`[website/source] ee could not ${what}: ${failure.status} ${failure.message}`)
      throw new AppUserError(
        `The server's deploy agent could not ${what}: ${failure.message}`,
        { cause: err },
      )
    }
    throw err
  }
  async function viaEe<T>(what: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call()
    } catch (err) {
      return eeError(what, err)
    }
  }

  async function resolve(app: string): Promise<ConnectedRepo> {
    const service = await services.get(app)
    if (!service) throw toolRefusal('data_not_found', `There is no app called ${app}.`, { app })
    const repo = (await repos.list()).find(
      (r) => sameName(r.fullName, service.repoFullName) && r.branch === service.branch,
    )
    if (!repo)
      throw toolRefusal(
        'not_configured',
        `${app} builds ${service.repoFullName} (${service.branch}), which is not connected any more. Connect it again under Website → GitHub.`,
        { app },
      )
    return repo
  }

  /** The branch head, fetched now into the mirror the deploys use, and the credential that fetched it. */
  async function head(app: string, repo: ConnectedRepo): Promise<{ remote: FetchInput; rev: string }> {
    const remote = await fetchInputFor(repo, app, mintToken)
    const { rev } = await viaEe(`fetch ${repo.fullName} (${repo.branch}) from GitHub`, () =>
      ee.fetchSource(remote),
    )
    return { remote, rev }
  }

  async function writeFix(repo: ConnectedRepo): Promise<WriteFix> {
    if (repo.authKind === 'deploy_key')
      return {
        reason: `The deploy key eigenEnterprise holds for ${repo.fullName} can only read. Turn on 'Allow write access' for the deploy key at ${keysUrl(repo.fullName)}`,
        fixUrl: keysUrl(repo.fullName),
      }
    if (repo.authKind === 'github_app') {
      const app = await githubApp()
      const where = app ? ` at ${appPermissionsUrl(app.appSlug)}` : ''
      return {
        reason: `The GitHub App can only read ${repo.fullName}. Grant it "Contents: Read and write" in the App's settings (Permissions & events)${where}, then accept the new permission for its installation.`,
        fixUrl: app ? appPermissionsUrl(app.appSlug) : null,
      }
    }
    return {
      reason: `${repo.fullName} is connected by its public link, without a key, so eigenEnterprise can read it but not write to it. Connect it with a deploy key that has 'Allow write access' turned on (${keysUrl(repo.fullName)}).`,
      fixUrl: keysUrl(repo.fullName),
    }
  }

  /** The file's text at `rev` (≤ 512 KB), or null when the branch has no such file. */
  async function contentAt(app: string, repo: ConnectedRepo, rev: string, path: string): Promise<string | null> {
    try {
      return (await ee.sourceFile({ name: mirrorName(app), rev, path, max: SOURCE_READ_MAX_BYTES })).content
    } catch (err) {
      const f = failureOf(err)
      if (f?.kind === 'server' && f.status === 404) return null
      if (f?.kind === 'server' && f.status === 413)
        throw toolRefusal('invalid_input', `${path} is larger than 512 KB (${SOURCE_READ_MAX_BYTES} bytes); only text files up to that size can be read or changed here.`, {
          app,
          path,
          limitBytes: SOURCE_READ_MAX_BYTES,
        })
      if (f?.kind === 'server' && (f.status === 400 || f.status === 415))
        throw toolRefusal('invalid_input', `${path} in ${repo.fullName}: ${f.message}`, { app, path })
      return eeError(`read ${path}`, err)
    }
  }

  /** The person who asked, for the commit's Co-authored-by trailer; the agent (past the owner's approval) is no person. */
  async function coAuthorOf(ctx: ToolContext): Promise<Person | null> {
    if (ctx.principal.kind !== 'human') return null
    const p = await person(ctx.principal.id)
    if (!p) throw toolRefusal('no_person', `No member ${ctx.principal.id} to name as the commit's co-author.`)
    const email = trailerSafe(p.email)
    return { name: trailerSafe(p.name) || email, email }
  }

  /** A refused commit, by ee's problem type (structured, never the message). */
  async function commitRefusal(err: unknown, app: string, repo: ConnectedRepo): Promise<never> {
    const f: EeFailure = failureOf(err)
    if (f?.kind === 'server') {
      if (f.type === SOURCE_PROBLEM.stale || f.type === SOURCE_PROBLEM.pushRejected)
        throw toolRefusal(
          'data_conflict',
          `${repo.branch} of ${repo.fullName} moved on GitHub while committing. Read the files again and redo the change.`,
          { app },
        )
      if (f.type === SOURCE_PROBLEM.syntax || f.type === SOURCE_PROBLEM.invalid)
        throw toolRefusal('invalid_input', f.message, { app })
      if (f.type === SOURCE_PROBLEM.pushDenied) {
        const fix = await writeFix(repo)
        throw toolRefusal('not_configured', fix.reason, { app, fixUrl: fix.fixUrl })
      }
      if (f.type === SOURCE_PROBLEM.pushRefused) {
        const branches = `https://github.com/${repo.fullName}/settings/branches`
        throw toolRefusal(
          'not_configured',
          `GitHub refused the push to ${repo.branch} of ${repo.fullName} by its own rules (for example a protected branch). Check the branch's rules at ${branches}. GitHub said: ${f.message}`,
          { app, fixUrl: branches },
        )
      }
      if (f.status === 413) throw toolRefusal('invalid_input', f.message, { app })
    }
    return eeError(`commit to ${repo.fullName} (${repo.branch})`, err)
  }

  return [
    {
      name: SOURCE_TOOLS.find,
      module: WEBSITE_MODULE_ID,
      summary:
        "Find exact texts in an app's repo: fetches the branch head, then lists the files (at most 20, most matches first) that contain each given text exactly (case-sensitive), with which texts each holds. Changes nothing.",
      auditClass: 'read',
      inputSchema: findInput,
      outputSchema: findOutput,
      permission: { roles: ['admin', 'agent'] },
      handler: async (_ctx, input): Promise<SourceFindResult> => {
        const i = findInput.parse(input)
        const repo = await resolve(i.app)
        const { rev } = await head(i.app, repo)
        const { files } = await viaEe(`search ${repo.fullName}`, () =>
          ee.grepSource({ name: mirrorName(i.app), rev, texts: i.texts }),
        )
        return { app: i.app, repo: repo.fullName, branch: repo.branch, rev, files }
      },
    },
    {
      name: SOURCE_TOOLS.read,
      module: WEBSITE_MODULE_ID,
      summary:
        "Read one text file (up to 512 KB) of an app's repo at the branch's current head, with its sha256. Changes nothing.",
      auditClass: 'read',
      inputSchema: readInput,
      outputSchema: readOutput,
      permission: { roles: ['admin', 'agent'] },
      handler: async (_ctx, input): Promise<SourceReadResult> => {
        const i = readInput.parse(input)
        const repo = await resolve(i.app)
        const { rev } = await head(i.app, repo)
        const content = await contentAt(i.app, repo, rev, i.path)
        if (content === null)
          throw toolRefusal('data_not_found', `${repo.fullName} has no file ${i.path} on ${repo.branch}.`, { app: i.app, path: i.path })
        return { app: i.app, repo: repo.fullName, branch: repo.branch, rev, path: i.path, content, sha256: sha256(content) }
      },
    },
    {
      name: SOURCE_TOOLS.commit,
      module: WEBSITE_MODULE_ID,
      summary:
        "Commit a change to an app's repo and push it to its branch (never forced): each change names a file, its exact current text (`before`; null for a new file) and the new text. Refused, with nothing written, when a file changed meanwhile or a .js/.mjs/.cjs/.json file would not parse. The commit is by eigenEnterprise, co-authored by the person who ran it. Does not deploy (run website.app_deploy). The agent needs the owner's approval.",
      auditClass: 'external',
      // It changes the company's code on GitHub, outside this server.
      approvalRisk: 'external',
      activity: (input: z.infer<typeof commitInput>, output?: SourceCommitResult) =>
        output
          ? `Committed ${input.changes.length} file(s) to ${output.repo} (${output.branch}): ${input.message}`
          : `Tried to commit ${input.changes.length} file(s) to the repo of ${input.app}: ${input.message}`,
      inputSchema: commitInput,
      outputSchema: commitOutput,
      permission: { roles: ['admin', 'agent'] },
      handler: async (ctx, input): Promise<SourceCommitResult> => {
        deployer(ctx, SOURCE_TOOLS.commit)
        const i = commitInput.parse(input)
        const paths = i.changes.map((c) => c.path)
        const twice = paths.find((p, n) => paths.indexOf(p) !== n)
        if (twice) throw toolRefusal('invalid_input', `${twice} is changed twice; give each file once.`, { app: i.app, path: twice })
        const files = i.changes.filter((c) => c.after !== c.before).map((c) => ({ path: c.path, content: c.after }))
        if (files.length === 0)
          throw toolRefusal('invalid_input', 'Every change leaves its file as it is; there is nothing to commit.', { app: i.app })
        const repo = await resolve(i.app)
        if (repo.authKind === 'public') {
          const fix = await writeFix(repo)
          throw toolRefusal('not_configured', fix.reason, { app: i.app, fixUrl: fix.fixUrl })
        }
        const coAuthor = await coAuthorOf(ctx)
        const { remote, rev } = await head(i.app, repo)
        // Nothing is written unless every file is exactly what the change was made against.
        for (const c of i.changes) {
          const current = await contentAt(i.app, repo, rev, c.path)
          if (c.before === null ? current !== null : current !== c.before)
            throw toolRefusal(
              'data_conflict',
              c.before === null
                ? `${c.path} already exists on ${repo.branch} of ${repo.fullName}; read it and change it instead.`
                : current === null
                  ? `${c.path} is no longer on ${repo.branch} of ${repo.fullName}; read the files again and redo the change.`
                  : `${c.path} changed on ${repo.branch} of ${repo.fullName} since this change was made; read it again and redo the change.`,
              { app: i.app, path: c.path, rev },
            )
        }
        const status = await viaEe('read the server status', () => ee.status())
        let commit: string
        try {
          ;({ commit } = await ee.commitSource({
            ...remote,
            base: rev,
            files,
            message: i.message,
            author: { name: COMMIT_AUTHOR_NAME, email: `ee@${status.settings.consoleHost}` },
            ...(coAuthor ? { coAuthor } : {}),
          }))
        } catch (err) {
          return commitRefusal(err, i.app, repo)
        }
        return {
          app: i.app,
          repo: repo.fullName,
          branch: repo.branch,
          parent: rev,
          commit,
          url: `https://github.com/${repo.fullName}/commit/${commit}`,
        }
      },
    },
    {
      name: SOURCE_TOOLS.writeCheck,
      module: WEBSITE_MODULE_ID,
      summary:
        "Can eigenEnterprise commit to an app's repo? A no-op test push of the branch's head (git push --dry-run). When it can't: the reason in plain words and the GitHub page that fixes it. Changes nothing.",
      auditClass: 'read',
      inputSchema: writeCheckInput,
      outputSchema: writeCheckOutput,
      permission: { roles: ['admin', 'agent'] },
      handler: async (_ctx, input): Promise<SourceWriteCheckResult> => {
        const i = writeCheckInput.parse(input)
        const repo = await resolve(i.app)
        const base = { app: i.app, repo: repo.fullName, branch: repo.branch }
        if (repo.authKind === 'public') return { ...base, canWrite: false, ...(await writeFix(repo)) }
        const { remote } = await head(i.app, repo)
        const out = await viaEe(`test a push to ${repo.fullName} (${repo.branch})`, () => ee.checkSourceWrite(remote))
        if (out.ok) return { ...base, canWrite: true, reason: null, fixUrl: null }
        if (out.denied) return { ...base, canWrite: false, ...(await writeFix(repo)) }
        return {
          ...base,
          canWrite: false,
          reason: out.message
            ? `GitHub did not accept a test push to ${repo.branch} of ${repo.fullName}: ${out.message}`
            : `GitHub did not accept a test push to ${repo.branch} of ${repo.fullName}.`,
          fixUrl: null,
        }
      },
    },
  ]
}
