import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SOURCE_PROBLEM, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { bindTestHost, TestToolError as KernelError } from 'eigen-sdk/official/test-kernel'
import { InMemoryConnectedRepoStore, type NewConnectedRepo } from '../github/repos-store'
import { websiteManifest } from '../manifest'
import { APP_AGENT_GATED_TOOLS, APP_TOOL_NAMES } from './manifest'
import { createSourceTools, SOURCE_TOOLS, type SourceEe } from './source-tools'
import { InMemoryServiceStore } from './store'
import { FakeEeError, FakeEeUnavailableError, fakeEeFailureOf } from './testing'

// toolRefusal throws the test kernel's TestToolError (named KernelError, carrying the code).
bindTestHost()

const HEAD = 'c'.repeat(40)
const COMMIT = 'd'.repeat(40)
const human: ToolContext = { principal: { id: 'u1', kind: 'human', roles: ['admin'] }, requestId: 'r' }
const viaBrain: ToolContext = { principal: { id: 'u1', kind: 'human', roles: ['admin'], via: 'brain', agentId: 'brain' }, requestId: 'r' }
const agent: ToolContext = { principal: { id: 'agent-1', kind: 'agent', roles: ['agent'] }, requestId: 'r' }
const service: ToolContext = { principal: { id: 'svc', kind: 'service', roles: ['admin'] }, requestId: 'r' }

const deployKeyRepo: NewConnectedRepo = {
  repoId: null,
  fullName: 'hikaru90/site',
  branch: 'main',
  htmlUrl: 'https://github.com/hikaru90/site',
  cloneUrl: 'git@github.com:hikaru90/site.git',
  visibility: 'private',
  authKind: 'deploy_key',
  installationId: null,
  deployKeyId: 'dk_' + 'a'.repeat(24),
  connectedBy: 'human:u1',
}
const appRepo: NewConnectedRepo = {
  ...deployKeyRepo,
  repoId: 7,
  cloneUrl: 'https://github.com/hikaru90/site.git',
  authKind: 'github_app',
  installationId: 99,
  deployKeyId: null,
}
const publicRepo: NewConnectedRepo = {
  ...deployKeyRepo,
  repoId: 8,
  cloneUrl: 'https://github.com/hikaru90/site.git',
  visibility: 'public',
  authKind: 'public',
  deployKeyId: null,
}

type Call = { verb: string; input: unknown }

/** ee's source verbs in memory: the mirror's files at HEAD; a commit records what it was given. */
class FakeSourceEe implements SourceEe {
  calls: Call[] = []
  files: Record<string, string> = {}
  grep: Array<{ path: string; matches: string[] }> = []
  commitError: unknown = null
  writeCheck = { ok: true, message: null as string | null, denied: false }
  unavailable = false
  private guard() {
    if (this.unavailable) throw new FakeEeUnavailableError()
  }
  async status() {
    this.guard()
    return { settings: { consoleHost: 'os.example.com' } } as Awaited<ReturnType<SourceEe['status']>>
  }
  async fetchSource(i: Parameters<SourceEe['fetchSource']>[0]) {
    this.guard()
    this.calls.push({ verb: 'fetchSource', input: i })
    return { mirror: `sources/${i.name}.git`, ref: i.ref, rev: HEAD }
  }
  async grepSource(i: Parameters<SourceEe['grepSource']>[0]) {
    this.calls.push({ verb: 'grepSource', input: i })
    return { files: this.grep }
  }
  async sourceFile(i: Parameters<SourceEe['sourceFile']>[0]) {
    this.calls.push({ verb: 'sourceFile', input: i })
    const content = this.files[i.path]
    if (content === undefined) throw new FakeEeError(404, `no file ${i.path} at ${i.rev.slice(0, 12)}`, 'urn:ee:error')
    if (Buffer.byteLength(content) > (i.max ?? 65536)) throw new FakeEeError(413, `${i.path} is larger than ${i.max} bytes`, 'urn:ee:error')
    return { path: i.path, size: Buffer.byteLength(content), content }
  }
  async commitSource(i: Parameters<SourceEe['commitSource']>[0]) {
    this.calls.push({ verb: 'commitSource', input: i })
    if (this.commitError) throw this.commitError
    return { commit: COMMIT }
  }
  async checkSourceWrite(i: Parameters<SourceEe['checkSourceWrite']>[0]) {
    this.calls.push({ verb: 'checkSourceWrite', input: i })
    return this.writeCheck
  }
}

async function setup(repo: NewConnectedRepo = deployKeyRepo) {
  const ee = new FakeSourceEe()
  ee.files = {
    'src/lib/content/features.js': "export const features = [{ title: 'Fast search' }]\n",
    'src/lib/content/search.js': "export const search = { title: 'Fast search' }\n",
  }
  const repos = new InMemoryConnectedRepoStore()
  await repos.add(repo)
  const services = new InMemoryServiceStore()
  await services.upsert({
    name: 'eigen-enterprise-website',
    kind: 'web',
    repoFullName: 'hikaru90/site',
    branch: 'main',
    repoId: repo.repoId,
    authKind: repo.authKind,
    autoDeploy: false,
    createdBy: 'human:u1',
  })
  const minted: number[] = []
  const tools = createSourceTools({
    ee,
    repos,
    services,
    eeFailureOf: fakeEeFailureOf,
    mintToken: async (id) => {
      minted.push(id)
      return 'ghs_TOKEN'
    },
    person: async (id) => (id === 'u1' ? { name: 'Ada Lovelace', email: 'ada@kindred.dev' } : null),
    githubApp: async () => ({ appSlug: 'eigen-kindred-ab12' }),
  })
  const tool = (name: string) => tools.find((t) => t.name === name) as ToolDescriptor
  const run = (name: string, input: unknown, ctx = human) => tool(name).handler(ctx, tool(name).inputSchema.parse(input))
  return { ee, repos, services, tools, tool, run, minted }
}

const APP = 'eigen-enterprise-website'
const refusal = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(KernelError)
  return err as KernelError & { code: string; details?: Record<string, unknown> }
}
const change = (over: Partial<{ path: string; before: string | null; after: string }> = {}) => ({
  path: 'src/lib/content/features.js',
  before: "export const features = [{ title: 'Fast search' }]\n",
  after: "export const features = [{ title: 'Faster search' }]\n",
  ...over,
})

describe('website.app_source_* are registered as the contract names them', () => {
  it('four tools on the manifest; only the commit changes anything, and it is approval-gated', async () => {
    const { tools } = await setup()
    expect(tools.map((t) => t.name)).toEqual([
      'website.app_source_find',
      'website.app_source_read',
      'website.app_source_commit',
      'website.app_source_write_check',
    ])
    for (const t of tools) {
      expect(APP_TOOL_NAMES).toContain(t.name)
      expect(websiteManifest.tools).toContain(t.name)
      expect(t.module).toBe('website')
      expect(t.permission.roles).toEqual(['admin', 'agent'])
    }
    const byName = new Map(tools.map((t) => [t.name, t]))
    expect(byName.get(SOURCE_TOOLS.find)!.auditClass).toBe('read')
    expect(byName.get(SOURCE_TOOLS.read)!.auditClass).toBe('read')
    expect(byName.get(SOURCE_TOOLS.writeCheck)!.auditClass).toBe('read')
    expect(byName.get(SOURCE_TOOLS.commit)!.auditClass).toBe('external')
    expect(byName.get(SOURCE_TOOLS.commit)!.approvalRisk).toBe('external')
    expect(APP_AGENT_GATED_TOOLS).toContain(SOURCE_TOOLS.commit)
    expect(websiteManifest.approvalGated).toContain(SOURCE_TOOLS.commit)
  })

  it('validates the contract inputs', async () => {
    const { tool } = await setup()
    const find = tool(SOURCE_TOOLS.find).inputSchema
    expect(find.safeParse({ app: APP, texts: ['Fast search'] }).success).toBe(true)
    expect(find.safeParse({ app: APP, texts: [] }).success).toBe(false)
    expect(find.safeParse({ app: APP, texts: ['ab'] }).success).toBe(false)
    expect(find.safeParse({ app: APP, texts: ['x'.repeat(301)] }).success).toBe(false)
    expect(find.safeParse({ app: APP, texts: Array.from({ length: 11 }, () => 'abc') }).success).toBe(false)
    expect(find.safeParse({ app: APP, texts: ['two\nlines'] }).success).toBe(false)
    const commit = tool(SOURCE_TOOLS.commit).inputSchema
    expect(commit.safeParse({ app: APP, message: 'm', changes: [change()] }).success).toBe(true)
    expect(commit.safeParse({ app: APP, message: '', changes: [change()] }).success).toBe(false)
    expect(commit.safeParse({ app: APP, message: 'x'.repeat(201), changes: [change()] }).success).toBe(false)
    expect(commit.safeParse({ app: APP, message: 'm', changes: [] }).success).toBe(false)
    expect(commit.safeParse({ app: APP, message: 'm', changes: Array.from({ length: 11 }, (_, n) => change({ path: `f${n}` })) }).success).toBe(false)
  })
})

describe('website.app_source_find', () => {
  it('fetches the branch head with the deploy key, then searches the mirror at that rev', async () => {
    const { ee, run } = await setup()
    ee.grep = [{ path: 'src/lib/content/features.js', matches: ['Fast search'] }]
    const out = await run(SOURCE_TOOLS.find, { app: APP, texts: ['Fast search'] })
    expect(out).toEqual({ app: APP, repo: 'hikaru90/site', branch: 'main', rev: HEAD, files: ee.grep })
    expect(ee.calls).toEqual([
      {
        verb: 'fetchSource',
        input: { name: 'gh-eigen-enterprise-website', url: 'git@github.com:hikaru90/site.git', ref: 'main', deployKeyId: deployKeyRepo.deployKeyId },
      },
      { verb: 'grepSource', input: { name: 'gh-eigen-enterprise-website', rev: HEAD, texts: ['Fast search'] } },
    ])
  })

  it('an unknown app is data_not_found; no ee is not_configured', async () => {
    const { ee, run } = await setup()
    expect((await refusal(run(SOURCE_TOOLS.find, { app: 'nope', texts: ['abc'] }))).code).toBe('data_not_found')
    ee.unavailable = true
    expect((await refusal(run(SOURCE_TOOLS.find, { app: APP, texts: ['abc'] }))).code).toBe('not_configured')
  })

  it('an app whose repo is no longer connected is not_configured', async () => {
    const { repos, run } = await setup()
    await repos.remove('hikaru90/site', 'main')
    expect((await refusal(run(SOURCE_TOOLS.find, { app: APP, texts: ['abc'] }))).code).toBe('not_configured')
  })
})

describe('website.app_source_read', () => {
  it('reads one file at the fresh head (asking ee for up to 512 KB), with the sha256 of its UTF-8 text', async () => {
    const { ee, run } = await setup()
    ee.files['src/big.js'] = `// ü\n${'a'.repeat(100 * 1024)}`
    const out = (await run(SOURCE_TOOLS.read, { app: APP, path: 'src/big.js' })) as { content: string; sha256: string; rev: string }
    expect(out).toMatchObject({ app: APP, repo: 'hikaru90/site', branch: 'main', rev: HEAD, path: 'src/big.js' })
    expect(out.content).toBe(ee.files['src/big.js'])
    expect(out.sha256).toBe(createHash('sha256').update(ee.files['src/big.js']!, 'utf8').digest('hex'))
    expect(ee.calls.at(-1)).toEqual({ verb: 'sourceFile', input: { name: 'gh-eigen-enterprise-website', rev: HEAD, path: 'src/big.js', max: 524288 } })
  })

  it('a missing file is data_not_found; a file over 512 KB is invalid_input naming the limit', async () => {
    const { ee, run } = await setup()
    expect((await refusal(run(SOURCE_TOOLS.read, { app: APP, path: 'nope.js' }))).code).toBe('data_not_found')
    ee.files['huge.json'] = 'a'.repeat(512 * 1024 + 1)
    const big = await refusal(run(SOURCE_TOOLS.read, { app: APP, path: 'huge.json' }))
    expect(big.code).toBe('invalid_input')
    expect(big.message).toContain('512 KB')
  })

  it('a path ee refuses (outside the repo, not a text file) is invalid_input', async () => {
    const { ee, run } = await setup()
    ee.sourceFile = async () => {
      throw new FakeEeError(400, 'path must be a plain path inside the repo, got "../x"', 'urn:ee:error')
    }
    expect((await refusal(run(SOURCE_TOOLS.read, { app: APP, path: '../x' }))).code).toBe('invalid_input')
  })
})

describe('website.app_source_commit', () => {
  it('a person: checks every before against the fresh head, then commits as eigenEnterprise co-authored by them, with the fetch credential', async () => {
    const { ee, run } = await setup()
    const out = await run(SOURCE_TOOLS.commit, {
      app: APP,
      message: 'SEO: "fast search" in the feature title',
      changes: [change(), { path: 'src/lib/content/new.js', before: null, after: 'export const x = 1\n' }],
    })
    expect(out).toEqual({
      app: APP,
      repo: 'hikaru90/site',
      branch: 'main',
      parent: HEAD,
      commit: COMMIT,
      url: `https://github.com/hikaru90/site/commit/${COMMIT}`,
    })
    const commit = ee.calls.find((c) => c.verb === 'commitSource')!.input
    expect(commit).toEqual({
      name: 'gh-eigen-enterprise-website',
      url: 'git@github.com:hikaru90/site.git',
      ref: 'main',
      deployKeyId: deployKeyRepo.deployKeyId,
      base: HEAD,
      files: [
        { path: 'src/lib/content/features.js', content: "export const features = [{ title: 'Faster search' }]\n" },
        { path: 'src/lib/content/new.js', content: 'export const x = 1\n' },
      ],
      message: 'SEO: "fast search" in the feature title',
      author: { name: 'eigenEnterprise', email: 'ee@os.example.com' },
      coAuthor: { name: 'Ada Lovelace', email: 'ada@kindred.dev' },
    })
  })

  it('the brain acting for a person names that person; the agent (past the owner’s approval) commits without a co-author; a service may not', async () => {
    const brain = await setup()
    await brain.run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }, viaBrain)
    expect((brain.ee.calls.find((c) => c.verb === 'commitSource')!.input as { coAuthor?: unknown }).coAuthor).toEqual({ name: 'Ada Lovelace', email: 'ada@kindred.dev' })
    const a = await setup()
    await a.run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }, agent)
    expect(a.ee.calls.find((c) => c.verb === 'commitSource')!.input).not.toHaveProperty('coAuthor')
    const s = await setup()
    expect((await refusal(s.run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }, service))).code).toBe('permission_denied')
    expect(s.ee.calls).toEqual([])
  })

  it('a GitHub App repo pushes with the installation token minted for the fetch (once)', async () => {
    const { ee, run, minted } = await setup(appRepo)
    await run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] })
    expect(minted).toEqual([99])
    expect(ee.calls.find((c) => c.verb === 'commitSource')!.input).toMatchObject({ url: 'https://github.com/hikaru90/site.git', token: 'ghs_TOKEN' })
  })

  it('refuses data_conflict, writing nothing, when a file changed meanwhile, was removed, or a new file already exists', async () => {
    const { ee, run } = await setup()
    const changed = await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change({ before: 'something older' })] }))
    expect(changed.code).toBe('data_conflict')
    const gone = await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change({ path: 'src/gone.js', before: 'x' })] }))
    expect(gone.code).toBe('data_conflict')
    const exists = await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change({ before: null })] }))
    expect(exists.code).toBe('data_conflict')
    expect(ee.calls.some((c) => c.verb === 'commitSource')).toBe(false)
  })

  it('refuses invalid_input for a path given twice or a change that changes nothing', async () => {
    const { ee, run } = await setup()
    expect((await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change(), change()] }))).code).toBe('invalid_input')
    const same = change({ after: change().before! })
    expect((await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [same] }))).code).toBe('invalid_input')
    expect(ee.calls).toEqual([])
  })

  it('maps ee’s typed refusals: syntax → invalid_input, stale/rejected → data_conflict, other ee failures stay errors', async () => {
    const { ee, run } = await setup()
    const commit = () => run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] })
    ee.commitError = new FakeEeError(422, 'src/lib/content/features.js does not parse: SyntaxError: missing ) after argument list', SOURCE_PROBLEM.syntax)
    const syntax = await refusal(commit())
    expect(syntax.code).toBe('invalid_input')
    expect(syntax.message).toContain('SyntaxError')
    for (const type of [SOURCE_PROBLEM.stale, SOURCE_PROBLEM.pushRejected]) {
      ee.commitError = new FakeEeError(409, 'moved', type)
      expect((await refusal(commit())).code).toBe('data_conflict')
    }
    ee.commitError = new FakeEeError(502, 'git push to main failed: Could not resolve host', SOURCE_PROBLEM.pushFailed)
    await expect(commit()).rejects.toThrow(/could not commit to hikaru90\/site/)
  })

  it('a read-only deploy key is not_configured, saying exactly what to turn on and where', async () => {
    const { ee, run } = await setup()
    ee.commitError = new FakeEeError(403, 'the remote refused write access to main: ERROR: The key you are authenticating with has been marked as read only.', SOURCE_PROBLEM.pushDenied)
    const err = await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }))
    expect(err.code).toBe('not_configured')
    expect(err.message).toContain("Turn on 'Allow write access' for the deploy key at https://github.com/hikaru90/site/settings/keys")
    expect(err.details).toMatchObject({ fixUrl: 'https://github.com/hikaru90/site/settings/keys' })
  })

  it('a GitHub App without write access is not_configured: grant "Contents: Read and write"', async () => {
    const { ee, run } = await setup(appRepo)
    ee.commitError = new FakeEeError(403, 'denied', SOURCE_PROBLEM.pushDenied)
    const err = await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }))
    expect(err.code).toBe('not_configured')
    expect(err.message).toContain('"Contents: Read and write"')
    expect(err.details).toMatchObject({ fixUrl: 'https://github.com/settings/apps/eigen-kindred-ab12/permissions' })
  })

  it('a protected branch is not_configured pointing at the branch rules; a public-link repo cannot be written at all', async () => {
    const { ee, run } = await setup()
    ee.commitError = new FakeEeError(403, 'protected branch hook declined', SOURCE_PROBLEM.pushRefused)
    const refused = await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }))
    expect(refused.code).toBe('not_configured')
    expect(refused.details).toMatchObject({ fixUrl: 'https://github.com/hikaru90/site/settings/branches' })
    const pub = await setup(publicRepo)
    expect((await refusal(pub.run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }))).code).toBe('not_configured')
    expect(pub.ee.calls).toEqual([])
  })

  it('a person the directory does not know is no_person (no anonymous commit for a human)', async () => {
    const { run } = await setup()
    const stranger: ToolContext = { principal: { id: 'u9', kind: 'human', roles: ['admin'] }, requestId: 'r' }
    expect((await refusal(run(SOURCE_TOOLS.commit, { app: APP, message: 'm', changes: [change()] }, stranger))).code).toBe('no_person')
  })
})

describe('website.app_source_write_check', () => {
  it('ok when the dry-run push goes through', async () => {
    const { ee, run } = await setup()
    expect(await run(SOURCE_TOOLS.writeCheck, { app: APP })).toEqual({ app: APP, repo: 'hikaru90/site', branch: 'main', canWrite: true, reason: null, fixUrl: null })
    expect(ee.calls.map((c) => c.verb)).toEqual(['fetchSource', 'checkSourceWrite'])
    expect(ee.calls[1]!.input).toEqual(ee.calls[0]!.input)
  })

  it('a read-only key: the reason in plain words and the deploy keys page', async () => {
    const { ee, run } = await setup()
    ee.writeCheck = { ok: false, message: 'ERROR: The key you are authenticating with has been marked as read only.', denied: true }
    expect(await run(SOURCE_TOOLS.writeCheck, { app: APP })).toMatchObject({
      canWrite: false,
      reason: expect.stringContaining("Turn on 'Allow write access'"),
      fixUrl: 'https://github.com/hikaru90/site/settings/keys',
    })
  })

  it('a public-link repo cannot write without asking ee; another failure carries git’s message and no fix page', async () => {
    const pub = await setup(publicRepo)
    expect(await pub.run(SOURCE_TOOLS.writeCheck, { app: APP })).toMatchObject({ canWrite: false, fixUrl: 'https://github.com/hikaru90/site/settings/keys' })
    expect(pub.ee.calls).toEqual([])
    const { ee, run } = await setup()
    ee.writeCheck = { ok: false, message: 'Could not resolve host: github.com', denied: false }
    expect(await run(SOURCE_TOOLS.writeCheck, { app: APP })).toMatchObject({
      canWrite: false,
      reason: expect.stringContaining('Could not resolve host'),
      fixUrl: null,
    })
  })
})
