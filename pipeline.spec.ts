import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from 'eigen-sdk/official'
import { bindTestHost, testBrainPrincipal, TestToolError, TestToolRegistry } from 'eigen-sdk/official/test-kernel'
import type { PageAudienceClassifier } from './page-audience'
import { InMemoryWebsiteStore } from './store'
import { createWebsiteTools } from './tools'

/**
 * Website's page tools through a registry (ported from the core's modules/website-pipeline.spec.ts
 * when website moved to its own repo): the SDK test kernel's TestToolRegistry stands in for the
 * kernel's (activation, roles, approval gating, input schemas, the activity sentence the audit event
 * carries). The core's audit-event shape, VCS commit and per-input approval scoping are the kernel
 * registry's own and stay in its specs.
 */
bindTestHost()

const ctx: ToolContext = {
  principal: { id: 'principal-1', kind: 'human', roles: ['admin', 'agent'] },
  requestId: 'req-1',
}

describe('website tools through the registry', () => {
  function makeRegistry(o: { gateAlways?: boolean } = {}) {
    const store = new InMemoryWebsiteStore()
    const descriptors = createWebsiteTools({
      store,
      classify: async () => ({ audience: 'public_website', reason: 'Public copy.' }),
    })
    // The kernel gates every approvalAlways tool in any approval mode.
    const gated = new Set(o.gateAlways ? descriptors.filter((d) => d.approvalAlways).map((d) => d.name) : [])
    const registry = new TestToolRegistry({ gated })
    for (const descriptor of descriptors) registry.register(descriptor)
    return { store, registry, activations: registry.activations }
  }

  it('create_page writes the store and records its activity', async () => {
    const { registry, store, activations } = makeRegistry()
    await activations.set('website', true)
    const result = await registry.execute('website.create_page', { slug: 'about', title: 'About', body: '# About' }, ctx)
    expect(result).toMatchObject({ slug: 'about', title: 'About', visibility: 'private' })
    expect(await store.getPage('about')).not.toBeNull()
    expect(registry.activities).toHaveLength(1)
  })

  it('duplicate slug fails loud: no silent overwrite, no activity', async () => {
    const { registry, store, activations } = makeRegistry()
    await activations.set('website', true)
    await registry.execute('website.create_page', { slug: 'a', title: 'First', body: 'x' }, ctx)
    await expect(
      registry.execute('website.create_page', { slug: 'a', title: 'Second', body: 'y' }, ctx),
    ).rejects.toThrow(/duplicate website slug: a/)
    expect((await store.getPage('a'))?.title).toBe('First')
    // Only the first, successful create left an activity.
    expect(registry.activities).toHaveLength(1)
  })

  it('update_page throws loud for an unknown slug', async () => {
    const { registry, activations } = makeRegistry()
    await activations.set('website', true)
    await expect(registry.execute('website.update_page', { slug: 'nope', title: 'x' }, ctx)).rejects.toThrow(
      /unknown website page: nope/,
    )
  })

  it('publish_page is the visibility flip and get_page reflects it', async () => {
    const { registry, activations } = makeRegistry()
    await activations.set('website', true)
    await registry.execute('website.create_page', { slug: 'a', title: 'A', body: 'x' }, ctx)
    await expect(registry.execute('website.publish_page', { slug: 'a', visibility: 'public' }, ctx)).resolves.toMatchObject({
      visibility: 'public',
    })
    await expect(registry.execute('website.get_page', { slug: 'a' }, ctx)).resolves.toMatchObject({ visibility: 'public', slug: 'a' })
    await registry.execute('website.publish_page', { slug: 'a', visibility: 'private' }, ctx)
    await expect(registry.execute('website.get_page', { slug: 'a' }, ctx)).resolves.toMatchObject({ visibility: 'private' })
  })

  it('delete_page waits for a person every time; approved, it deletes exactly that page', async () => {
    const gatedRun = makeRegistry({ gateAlways: true })
    await gatedRun.activations.set('website', true)
    await gatedRun.registry.execute('website.create_page', { slug: 'a', title: 'A', body: 'x' }, ctx)
    const agent: ToolContext = { principal: { id: 'orchestrator', kind: 'agent', roles: ['admin', 'agent'] }, requestId: 'req-2' }
    // Gated even with an empty policy (approvalAlways), for the agent and a person alike.
    await expect(gatedRun.registry.execute('website.delete_page', { slug: 'a' }, agent)).rejects.toMatchObject({ code: 'approval_required' })
    await expect(gatedRun.registry.execute('website.delete_page', { slug: 'a' }, ctx)).rejects.toMatchObject({ code: 'approval_required' })
    expect(await gatedRun.store.getPage('a')).not.toBeNull()

    // The approved run (the kernel re-runs the approved call).
    const { registry, store, activations } = makeRegistry()
    await activations.set('website', true)
    await registry.execute('website.create_page', { slug: 'a', title: 'A', body: 'x' }, ctx)
    await registry.execute('website.create_page', { slug: 'b', title: 'B', body: 'x' }, ctx)
    await expect(registry.execute('website.delete_page', { slug: 'a' }, agent)).resolves.toMatchObject({ slug: 'a' })
    expect(await store.getPage('a')).toBeNull()
    expect(await store.getPage('b')).not.toBeNull()
    expect(registry.activities.at(-1)).toBe('Deleted the A page')
  })

  it('list_pages filters by kind and visibility', async () => {
    const { registry, activations } = makeRegistry()
    await activations.set('website', true)
    await registry.execute('website.create_page', { slug: 'home', title: 'H', body: 'x', visibility: 'public' }, ctx)
    await registry.execute('website.create_page', { slug: 'handbook', title: 'HB', body: 'x', kind: 'doc' }, ctx)
    await expect(registry.execute('website.list_pages', {}, ctx)).resolves.toHaveLength(2)
    await expect(registry.execute('website.list_pages', { visibility: 'public' }, ctx)).resolves.toHaveLength(1)
    await expect(registry.execute('website.list_pages', { kind: 'doc' }, ctx)).resolves.toMatchObject([
      expect.objectContaining({ slug: 'handbook' }),
    ])
  })

  it('read tools record no activity', async () => {
    const { registry, activations } = makeRegistry()
    await activations.set('website', true)
    await registry.execute('website.list_pages', {}, ctx)
    expect(registry.activities).toHaveLength(0)
  })

  it('gates on module activation (fail closed) and on principal roles', async () => {
    const { registry, activations } = makeRegistry()
    await activations.set('website', false)
    await expect(registry.execute('website.get_page', { slug: 'a' }, ctx)).rejects.toMatchObject({ code: 'module_inactive' })
    await activations.set('website', true)
    await expect(
      registry.execute('website.get_page', { slug: 'a' }, { ...ctx, principal: { id: 'p2', kind: 'human', roles: ['viewer'] } }),
    ).rejects.toSatisfy((err: unknown) => err instanceof TestToolError && err.code === 'permission_denied')
  })
})

describe('internal-document guard on agent page writes (Contribute: never a website page)', () => {
  // The company brain acting as the owner (CB3): still judged — it is not the owner's own click.
  const agent: ToolContext = { principal: testBrainPrincipal({ id: 'owner-1', roles: ['admin', 'member'] }, 'orchestrator'), requestId: 'req-agent' }
  const service: ToolContext = { principal: { id: 'svc-1', kind: 'service', roles: ['admin', 'agent'] }, requestId: 'req-svc' }
  const human: ToolContext = { principal: { id: 'owner-1', kind: 'human', roles: ['admin', 'agent'] }, requestId: 'req-human' }

  async function setup(verdict: Awaited<ReturnType<PageAudienceClassifier>>) {
    const store = new InMemoryWebsiteStore()
    const classify = vi.fn<PageAudienceClassifier>().mockResolvedValue(verdict)
    const registry = new TestToolRegistry()
    await registry.activations.set('website', true)
    for (const d of createWebsiteTools({ store, classify })) registry.register(d)
    return { store, classify, registry }
  }
  const internal = { audience: 'internal_document', reason: 'Fundraising terms for investors.' } as const
  const publicCopy = { audience: 'public_website', reason: 'Product page for visitors.' } as const
  const deck = { slug: 'pitch-deck', title: 'Seed pitch deck', body: '# We raise €1.5M', kind: 'doc' as const }

  it('create_page refuses an internal document: no page, a clear error naming Drive and Memory › Documents', async () => {
    const { registry, store, classify } = await setup(internal)
    const err = (await registry.execute('website.create_page', deck, agent).catch((e: unknown) => e)) as TestToolError
    expect(err).toBeInstanceOf(TestToolError)
    expect(err).toMatchObject({
      code: 'invalid_input',
      details: {
        refused: 'internal_document',
        reason: 'Fundraising terms for investors.',
        saveWith: ['drive.create_document', 'memory.create_text_file'],
      },
    })
    expect(err.message).toMatch(/not put on the website/i)
    expect(err.message).toContain('Fundraising terms for investors.')
    expect(err.message).toContain('drive.create_document')
    expect(err.message).toContain('memory.create_text_file')
    expect(await store.getPage('pitch-deck')).toBeNull()
    expect(classify).toHaveBeenCalledWith({
      userId: 'owner-1',
      page: { slug: 'pitch-deck', title: 'Seed pitch deck', body: '# We raise €1.5M', kind: 'doc', visibility: 'private' },
    })
  })

  it('create_page creates public website content', async () => {
    const { registry, store, classify } = await setup(publicCopy)
    await expect(registry.execute('website.create_page', { slug: 'pricing', title: 'Pricing', body: '# Plans' }, agent)).resolves.toMatchObject({
      slug: 'pricing',
    })
    expect(await store.getPage('pricing')).not.toBeNull()
    expect(classify).toHaveBeenCalledTimes(1)
  })

  it('service principals are checked too; without an acting person the principal is the gateway identity', async () => {
    const { registry, store, classify } = await setup(internal)
    await expect(registry.execute('website.create_page', deck, service)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await store.getPage('pitch-deck')).toBeNull()
    expect(classify.mock.calls[0]![0].userId).toBe('svc-1')
  })

  it('a person writing their own page is never second-guessed (no classifier call)', async () => {
    const { registry, store, classify } = await setup(internal)
    await expect(registry.execute('website.create_page', deck, human)).resolves.toMatchObject({ slug: 'pitch-deck' })
    await expect(registry.execute('website.update_page', { slug: 'pitch-deck', body: '# More' }, human)).resolves.toMatchObject({ body: '# More' })
    await expect(registry.execute('website.publish_page', { slug: 'pitch-deck', visibility: 'public' }, human)).resolves.toMatchObject({
      visibility: 'public',
    })
    expect(await store.getPage('pitch-deck')).not.toBeNull()
    expect(classify).not.toHaveBeenCalled()
  })

  it('update_page judges the page as it would read after the change; internal → unchanged', async () => {
    const { registry, store, classify } = await setup(internal)
    await store.createPage({ slug: 'about', title: 'About', body: '# About us' })
    await expect(
      registry.execute('website.update_page', { slug: 'about', body: '# Project brief (internal)' }, agent),
    ).rejects.toMatchObject({ code: 'invalid_input', details: { refused: 'internal_document' } })
    expect((await store.getPage('about'))?.body).toBe('# About us')
    expect(classify).toHaveBeenCalledWith({
      userId: 'owner-1',
      page: { slug: 'about', title: 'About', body: '# Project brief (internal)', kind: 'page', visibility: 'private' },
    })
  })

  it('update_page on an unknown slug fails loud as before (nothing to judge)', async () => {
    const { registry, classify } = await setup(publicCopy)
    await expect(registry.execute('website.update_page', { slug: 'nope', title: 'x' }, agent)).rejects.toThrow(/unknown website page: nope/)
    expect(classify).not.toHaveBeenCalled()
  })

  it('publish_page to public judges the stored page; internal → stays private', async () => {
    const { registry, store, classify } = await setup(internal)
    await store.createPage({ slug: 'deck', title: 'Deck', body: '# Investors only' })
    await expect(registry.execute('website.publish_page', { slug: 'deck', visibility: 'public' }, agent)).rejects.toMatchObject({
      code: 'invalid_input',
      details: { refused: 'internal_document' },
    })
    expect((await store.getPage('deck'))?.visibility).toBe('private')
    expect(classify).toHaveBeenCalledWith({
      userId: 'owner-1',
      page: { slug: 'deck', title: 'Deck', body: '# Investors only', kind: 'page', visibility: 'public' },
    })
  })

  it('taking a page private is never blocked (no classifier call)', async () => {
    const { registry, store, classify } = await setup(internal)
    await store.createPage({ slug: 'deck', title: 'Deck', body: 'x', visibility: 'public' })
    await expect(registry.execute('website.publish_page', { slug: 'deck', visibility: 'private' }, agent)).resolves.toMatchObject({
      visibility: 'private',
    })
    expect(classify).not.toHaveBeenCalled()
  })

  it('a classifier failure fails the call loud and creates nothing (no fallback)', async () => {
    const { registry, store, classify } = await setup(publicCopy)
    classify.mockRejectedValueOnce(new Error('The AI’s answer could not be read'))
    await expect(registry.execute('website.create_page', deck, agent)).rejects.toThrow(/could not be read/)
    expect(await store.getPage('pitch-deck')).toBeNull()
  })
})
