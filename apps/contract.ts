import { z } from 'zod'

/**
 * A service's build contract (ee's AppContract, plan/phase-substrate.md §3.3).
 * It comes from the repo's ee.json when there is one; otherwise from the
 * owner's form, which ee stores in the COMPANY repo (the workload's
 * `contract`), never in the app's repo. A runtime the catalog lacks is a
 * catalog gap (D16): an eigen change, not a container.
 */

import type { EeAppContract, EeCatalog, EeRepoContract, Locale } from 'eigen-sdk/official'
import { keyed, renderText, text, textOf, type Text } from '../text'

export type AppContract = EeAppContract
export type Catalog = EeCatalog
export type RepoContract = EeRepoContract

/** A plain sentence for the owner (and for the agent to relay); detail stays in `cause`. */
export class AppUserError extends Error {
  /** A catalog text (translated at the boundary, text.ts), or a sentence that is already final. */
  constructor(message: string | Text, options?: { cause?: unknown }) {
    super(typeof message === 'string' ? message : '', options)
    this.name = 'AppUserError'
    if (typeof message !== 'string') keyed(this, message)
  }
}

export class CatalogGapUserError extends AppUserError {
  readonly code = 'catalog_gap'
  constructor(
    readonly missing: string[],
    message: string | Text,
  ) {
    super(message)
    this.name = 'CatalogGapUserError'
  }
}

const ENV_KEY = /^[A-Z_][A-Z0-9_]*$/
const CMD = z.string().trim().max(400)

export const contractFormSchema = z
  .object({
    runtime: z.enum(['node', 'static']),
    nodeVersion: z
      .string()
      .regex(/^\d{2}$/, 'a Node.js major version, e.g. 22')
      .optional(),
    install: CMD.default(''),
    build: CMD.default(''),
    start: CMD.default(''),
    health: z
      .string()
      .trim()
      .startsWith('/', 'the health path starts with /')
      .max(200)
      .default('/'),
    portEnv: z.string().regex(ENV_KEY, 'a variable name like PORT').optional(),
    staticDir: z
      .string()
      .regex(/^[a-zA-Z0-9._/-]+$/)
      .optional(),
  })
  .strict()

export type ContractForm = z.input<typeof contractFormSchema>

/** Characters that only mean something to a shell; ee runs argv, so they would be passed literally. */
const SHELL_SYNTAX = /[;&|<>`$\\(){}]/

/** Which command a sentence is about (its words are the catalog's). */
export type CommandLabel = 'install' | 'build' | 'start'
const LABEL: Record<CommandLabel, Text> = {
  install: text('website_err_label_install'),
  build: text('website_err_label_build'),
  start: text('website_err_label_start'),
}

function argv(label: CommandLabel, raw: string): string[] {
  if (/["']/.test(raw)) {
    throw new AppUserError(text('website_err_cmd_quotes', { label: LABEL[label] }))
  }
  if (SHELL_SYNTAX.test(raw)) {
    throw new AppUserError(text('website_err_cmd_shell', { label: LABEL[label] }))
  }
  return raw.split(/\s+/).filter(Boolean)
}

/** Why ee could not run this command as argv, in plain words; null when it can. */
export function commandProblem(label: CommandLabel, raw: string, locale: Locale): string | null {
  try {
    argv(label, raw)
    return null
  } catch (err) {
    const t = textOf(err)
    if (t) return renderText(t, locale)
    throw err
  }
}

export function contractFromForm(input: ContractForm): AppContract {
  const f = contractFormSchema.parse(input)
  const steps: Array<[CommandLabel, string]> = [
    ['install', f.install],
    ['build', f.build],
  ]
  const build = steps.filter(([, c]) => c !== '').map(([label, c]) => argv(label, c))
  if (f.runtime === 'static') {
    if (!f.staticDir)
      throw new AppUserError(text('website_err_static_dir'))
    return {
      runtime: 'static',
      build,
      preStart: [],
      staticDir: f.staticDir,
      health: f.health,
      services: [],
      capabilities: [],
    }
  }
  if (!f.nodeVersion) throw new AppUserError(text('website_err_node_version'))
  if (!f.start)
    throw new AppUserError(text('website_err_node_start'))
  return {
    runtime: 'node',
    node: f.nodeVersion,
    build,
    start: argv('start', f.start),
    preStart: [],
    health: f.health,
    ...(f.portEnv ? { portEnv: f.portEnv } : {}),
    services: [],
    capabilities: [],
  }
}

function describeMissing(entry: string): string {
  const node = /^runtime node@(\d+)$/.exec(entry)
  return node ? `Node.js ${node[1]}` : entry
}

export function gapError(missing: string[], catalog: Catalog): CatalogGapUserError {
  const offered = catalog.runtimes.node.map((v) => `Node.js ${v}`).join(', ')
  return new CatalogGapUserError(
    missing,
    text('website_err_catalog_gap', {
      missing: missing.map(describeMissing).join(', '),
      offered: offered || text('website_err_no_node'),
    }),
  )
}

function catalogGaps(c: AppContract, catalog: Catalog): string[] {
  const missing: string[] = []
  if (c.runtime === 'node' && c.node && !catalog.runtimes.node.includes(c.node))
    missing.push(`runtime node@${c.node}`)
  for (const s of c.services) if (!catalog.services.includes(s)) missing.push(`service ${s}`)
  for (const cap of c.capabilities)
    if (!catalog.capabilities.includes(cap)) missing.push(`capability ${cap}`)
  return missing
}

export type ResolvedContract = { source: 'repo' | 'form'; contract: AppContract }

/**
 * ee.json in the repo wins. Without one: the form just submitted, else the
 * app's saved build settings (the last healthy form deploy), else the
 * contract ee still holds, else ask for the form.
 */
export function resolveContract(i: {
  repo: RepoContract
  form: ContractForm | null
  stored: AppContract | null
  catalog: Catalog
}): ResolvedContract {
  if (i.repo.present) {
    if (i.repo.error || !i.repo.contract) {
      throw new AppUserError(
        i.repo.error
          ? text('website_err_ee_json_bad', { error: i.repo.error })
          : text('website_err_ee_json_empty'),
      )
    }
    if (i.repo.gap && i.repo.gap.length > 0) throw gapError(i.repo.gap, i.catalog)
    return { source: 'repo', contract: i.repo.contract }
  }
  const contract = i.form ? contractFromForm(i.form) : i.stored
  if (!contract) {
    throw new AppUserError(text('website_err_no_ee_json'))
  }
  const missing = catalogGaps(contract, i.catalog)
  if (missing.length > 0) throw gapError(missing, i.catalog)
  return { source: 'form', contract }
}

/** The build form's terms for a stored contract (to apply a suggested change and redeploy). */
export function formFromContract(c: AppContract): ContractForm {
  if (c.build.length > 2) {
    throw new AppUserError(text('website_err_too_many_steps'))
  }
  return {
    runtime: c.runtime,
    ...(c.node ? { nodeVersion: c.node } : {}),
    install: c.build[0]?.join(' ') ?? '',
    build: c.build[1]?.join(' ') ?? '',
    start: c.start?.join(' ') ?? '',
    health: c.health,
    ...(c.portEnv ? { portEnv: c.portEnv } : {}),
    ...(c.staticDir ? { staticDir: c.staticDir } : {}),
  }
}
