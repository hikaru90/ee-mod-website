import { describe, expect, it, vi } from 'vitest'
import { hostReadiness, type ModuleEe, type ToolDescriptor } from 'eigen-sdk/official'
import type { DomainsList } from 'eigen-sdk/official/published/domains/domains'
import { InMemoryServiceStore } from '../../../../../apps/store'
import { FakeEe, fakeServerDeps, fakeShowsOf, transportEe } from '../../../../../apps/testing'
import { createAppTools } from '../../../../../apps/tools'
import { createDomainTools } from '../../../../../apps/domain-tools'
import { InMemoryConnectedRepoStore } from '../../../../../github/repos-store'
import { createSubstrateTools } from '../../../../../hosting/tools'
import { bindWebsiteTestHost } from '../../../../../test-host'
import { z } from 'zod'

/**
 * /m/website/apps/[name]: load and actions (ported from the core's
 * src/lib/server/domains/website-app-page.spec.ts when website moved to its own repo). The owner's
 * clicks run the website's tools through the SDK test host (pageActions().runAsClick: the click is
 * their approval, as live). `domains.list` is the domains module's tool (hikaru90/ee-mod-domains): here
 * a double that lists the box's routes with the shape and readiness rule the SDK publishes for it.
 */

vi.mock('../../../../../page-auth', () => ({ requireAdmin: async (e: { locals: { user: unknown } }) => e.locals.user }))

import { actions, load } from './+page.server'

/** domains.list over the fake box: every routed host, DNS all ok, what it shows by ee's status. */
function fakeDomainsList(ee: FakeEe): ToolDescriptor {
  return {
    name: 'domains.list',
    module: 'domains',
    description: 'domains.list double',
    auditClass: 'read',
    permission: { roles: ['admin'] },
    inputSchema: z.object({}),
    handler: async (): Promise<DomainsList> => {
      const status = await ee.status()
      return {
        managed: true,
        reason: null,
        hosted: null,
        apps: ee.workloads.map((w) => w.name),
        errors: [],
        domains: [
          {
            name: 'ee.localhost',
            source: 'connected',
            bought: null,
            hosts: ee.routes.map((r) => ({
              host: r.host,
              shows: fakeShowsOf(status, r.host),
              email: null,
              records: [],
              claim: null,
              certificate: null,
              httpsOnly: null,
            })),
          },
        ],
      }
    },
  } as unknown as ToolDescriptor
}

async function setup() {
  const ee = new FakeEe()
  ee.routes = [
    { host: 'os.ee.localhost', workload: 'os' },
    { host: 'shop.ee.localhost', workload: 'shop' },
  ]
  ee.workloads = [
    {
      name: 'shop',
      tier: 'app',
      source: { kind: 'release' },
      deploy: { auto: false },
      contract: null,
      secrets: [],
      declaredSecrets: ['STRIPE_KEY'],
      live: { release: 'r1', slot: 'a' },
      lastError: null,
    },
  ] as typeof ee.workloads
  ee.secretNames['shop'] = ['API_KEY']
  const repos = new InMemoryConnectedRepoStore()
  await repos.add({
    repoId: 1,
    fullName: 'kindred/shop',
    branch: 'main',
    htmlUrl: 'https://github.com/kindred/shop',
    cloneUrl: 'https://github.com/kindred/shop.git',
    visibility: 'public',
    authKind: 'public',
    installationId: null,
    deployKeyId: null,
    connectedBy: 'human:u1',
  })
  const services = new InMemoryServiceStore()
  await services.upsert({
    name: 'shop',
    kind: 'web',
    repoFullName: 'kindred/shop',
    branch: 'main',
    repoId: 1,
    authKind: 'public',
    autoDeploy: false,
    createdBy: 'human:u1',
  })
  // substrate tools (secrets, managed state) through a recording ee transport
  // that serves the same fake server state.
  const eeHttp: string[] = []
  const client = transportEe(async (method, path) => {
    eeHttp.push(`${method} ${path}`)
    if (method === 'GET' && path === '/v1/status') return { status: 200, data: await ee.status() }
    return { status: 200, data: { ok: true, reconcileError: null } }
  }) as unknown as ModuleEe
  const mailKeys = {
    minted: [] as string[],
    revoked: [] as string[],
    async mint(i: { userId: string; name: string }) {
      mailKeys.minted.push(i.name)
      return { id: `key-${mailKeys.minted.length}`, raw: 'eigen_RAW_SECRET' }
    },
    async revoke(id: string) {
      mailKeys.revoked.push(id)
    },
  }
  const server = fakeServerDeps()
  const tools: ToolDescriptor[] = [
    ...createAppTools({ ee, repos, services, mintToken: async () => 'x', mailKeys, ...server }),
    ...createDomainTools({ ee: ee as never, services, ...server }),
    ...createSubstrateTools({ client, ...server }),
    fakeDomainsList(ee),
  ]
  bindWebsiteTestHost({ tools })
  return { ee, eeHttp, services, mailKeys }
}

const user = { id: 'u1' }
const event = (extra: Record<string, unknown> = {}) =>
  ({ locals: { user }, params: {}, url: new URL('https://console.test/'), ...extra }) as never

function formRequest(fields: Record<string, string>) {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return new Request('http://x', { method: 'POST', body })
}

describe('/m/website/apps/[name]', () => {
  it('the domains.list double reads as Live through the SDK readiness rule, in the reader’s language', () => {
    type Host = Parameters<typeof hostReadiness>[0]
    const live: Host = { host: 'h', shows: { kind: 'app', app: 'shop' }, email: null, records: [], claim: null, certificate: null, httpsOnly: null }
    expect(hostReadiness(live, 'en').label).toBe('Live')
    expect(hostReadiness(live, 'de').label).toBe('Live')
    const pending = { ...live, certificate: { state: 'pending' } } as unknown as Host
    expect(hostReadiness(pending, 'en').label).toBe('Certificate pending')
    expect(hostReadiness(pending, 'de').label).toBe('Zertifikat ausstehend')
  })

  it("loads the app, its logs, the workload's secret names and the managed state", async () => {
    await setup()
    const data = (await load(event({ params: { name: 'shop' } }))) as {
      app: { name: string; domains: string[]; status: string }
      managed: boolean
      secretNames: string[]
      logs: string[]
    }
    expect(data.app).toMatchObject({
      name: 'shop',
      status: 'healthy',
      domains: ['shop.ee.localhost'],
    })
    expect(data.managed).toBe(true)
    // Declared names only — never a value.
    expect(data.secretNames).toEqual(['API_KEY', 'STRIPE_KEY'])
    expect(data.logs).toEqual(['listening on 4100'])
  })

  it('shows its addresses with their status; changing them is Settings › Domains’ job', async () => {
    await setup()
    const data = (await load(event({ params: { name: 'shop' } }))) as Record<string, unknown>
    expect(data).toMatchObject({
      addresses: [{ host: 'shop.ee.localhost', label: 'Live', on: true }],
      addressesError: null,
    })
    expect(Object.keys(actions)).not.toContain('domainSet')
    expect(Object.keys(actions)).not.toContain('domainRemove')
  })

  it('an unknown app is a plain 404', async () => {
    await setup()
    await expect(load(event({ params: { name: 'ghost' } }))).rejects.toMatchObject({ status: 404 })
  })

  it('the saved build settings survive ee losing the workload: the form comes prefilled', async () => {
    const { ee, services } = await setup()
    const row = (await services.get('shop'))!
    services.rows.set('shop', {
      ...row,
      state: 'healthy',
      contract: {
        runtime: 'node',
        nodeVersion: '22',
        install: 'npm install --omit=dev',
        start: 'node index.js',
        health: '/',
      },
    })
    ee.workloads = []
    const data = (await load(event({ params: { name: 'shop' } }))) as {
      app: { contractSource: string }
      contractFields: { runtime: string; install: string; start: string } | null
    }
    expect(data.app.contractSource).toBe('form')
    expect(data.contractFields).toMatchObject({
      runtime: 'node@22',
      install: 'npm install --omit=dev',
      start: 'node index.js',
    })
  })

  describe('secretSet', () => {
    it('sets a sealed secret through substrate.secret_set and never returns the value', async () => {
      const { eeHttp } = await setup()
      const out = (await actions.secretSet(
        event({
          params: { name: 'shop' },
          request: formRequest({ name: 'STRIPE_KEY', value: 'sk-live-SECRET-VALUE' }),
        }),
      )) as { action: string; ok: boolean; message: string }
      expect(out.ok).toBe(true)
      expect(out.message).toContain('STRIPE_KEY')
      expect(eeHttp).toContain('POST /v1/secrets')
      expect(JSON.stringify(out)).not.toContain('sk-live')
    })

    it('EE_API_KEY cannot be set by hand: the email switch owns it', async () => {
      const { eeHttp } = await setup()
      const out = (await actions.secretSet(
        event({
          params: { name: 'shop' },
          request: formRequest({ name: 'EE_API_KEY', value: 'eigen_whatever' }),
        }),
      )) as { status: number; data: { error: string } }
      expect(out.status).toBe(400)
      expect(out.data.error).toContain('Allow this app to send email')
      expect(eeHttp).not.toContain('POST /v1/secrets')
    })

    it('a bad variable name is a plain sentence naming the field, not a raw zod error', async () => {
      await setup()
      const out = (await actions.secretSet(
        event({
          params: { name: 'shop' },
          request: formRequest({ name: 'stripe_key', value: 'v' }),
        }),
      )) as { status: number; data: { action: string; error: string } }
      expect(out.status).toBe(400)
      expect(out.data.error).toBe('Check the variable name: CAPITALS, digits and _, like API_KEY.')
    })
  })

  describe('mailEnable / mailDisable ("Allow this app to send email")', () => {
    it('load tells whether email is on and where the how-to lives', async () => {
      await setup()
      const data = (await load(event({ params: { name: 'shop' } }))) as {
        app: { mail: { enabled: boolean } }
        howtoUrl: string
      }
      expect(data.app.mail).toEqual({ enabled: false })
      expect(data.howtoUrl).toBe('https://console.test/docs/send-mail.md')
    })

    it('turning it on mints a mail-only key for the app, seals it through ee, and says so without the key', async () => {
      const { eeHttp, services, mailKeys } = await setup()
      const out = (await actions.mailEnable(
        event({ params: { name: 'shop' }, request: formRequest({}) }),
      )) as { action: string; ok: boolean; message: string }
      expect(out).toMatchObject({ action: 'mailEnable', ok: true })
      expect(out.message).toContain('Email is on')
      expect(mailKeys.minted).toEqual(['app:shop'])
      expect((await services.get('shop'))!.mailKeyId).toBe('key-1')
      expect(JSON.stringify(out)).not.toContain('eigen_RAW')
      // The page's own ee client is not the path: the app tools' ee (the fake) sealed it.
      expect(eeHttp).not.toContain('POST /v1/secrets')
      const data = (await load(event({ params: { name: 'shop' } }))) as {
        app: { mail: { enabled: boolean } }
      }
      expect(data.app.mail).toEqual({ enabled: true })
    })

    it('turning it off revokes the key at once', async () => {
      const { services, mailKeys } = await setup()
      await actions.mailEnable(event({ params: { name: 'shop' }, request: formRequest({}) }))
      const out = (await actions.mailDisable(
        event({ params: { name: 'shop' }, request: formRequest({}) }),
      )) as { action: string; ok: boolean; message: string }
      expect(out).toMatchObject({ action: 'mailDisable', ok: true })
      expect(out.message).toContain('revoked')
      expect(mailKeys.revoked).toEqual(['key-1'])
      expect((await services.get('shop'))!.mailKeyId).toBeNull()
    })
  })

  describe('remove', () => {
    it('removes the app and redirects to the overview', async () => {
      await setup()
      await expect(
        actions.remove(event({ params: { name: 'shop' }, request: formRequest({}) })),
      ).rejects.toMatchObject({ status: 303, location: '/m/website' })
    })
  })
})
