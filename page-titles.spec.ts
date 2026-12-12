import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every page of this module titles itself "<Page> · <Section> · eigenEnterprise" through docTitle
 * (plan/phase-module-releases.md §9; ported from the core's src/routes/shell-guard.spec.ts when the
 * module moved to its own repo). The public company website is exempt, exactly as in the core: it is
 * served outside the shell (forwarder s/[...path]) and titles itself as the company's own site.
 */
const PAGES_OUTSIDE_SHELL = new Set([
  's', // the public website index
  's/[slug]', // a public website page
])

const routesDir = path.join(import.meta.dirname, 'routes')

function pageRoutes(dir: string, rel = ''): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name)
    if (statSync(abs).isDirectory()) out.push(...pageRoutes(abs, rel ? `${rel}/${name}` : name))
    else if (name === '+page.svelte') out.push(rel)
  }
  return out
}

const routes = pageRoutes(routesDir)

describe('page titles (shell guard)', () => {
  it('finds the pages (the walk itself works)', () => {
    expect(routes).toContain('m/website')
    expect(routes).toContain('s/[slug]')
  })

  it('the exemptions name no page that is gone', () => {
    for (const r of PAGES_OUTSIDE_SHELL) expect(routes).toContain(r)
  })

  it('every page titles itself through docTitle', () => {
    const untitled = routes
      .filter((r) => !PAGES_OUTSIDE_SHELL.has(r))
      .filter((r) => !/<title>\{docTitle\(/.test(readFileSync(path.join(routesDir, r, '+page.svelte'), 'utf8')))
    expect(untitled).toEqual([])
  })
})
