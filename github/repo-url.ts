/**
 * Parses owner/repo out of a github.com repository link (https, or the SSH
 * forms git@github.com:owner/repo.git / ssh://git@github.com/owner/repo.git). This is structured
 * parsing of a URL format (host + path segments), not a guess at meaning.
 * Messages are plain words for the owner.
 */

import { renderText, text, type Text, type WebsiteKey } from '../text'

/** A refusal: `text` is the catalog sentence (any language), `message` its English. */
export type ParsedRepo =
  | { ok: true; owner: string; repo: string; branch: string | null }
  | { ok: false; message: string; text: Text }

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const NAME = /^[A-Za-z0-9_.-]{1,100}$/
const SHORT_FORM = /^[^/:\s.]+\/[^/:\s]+$/
const HOSTS = new Set(['github.com', 'www.github.com'])

const fail = (key: WebsiteKey): ParsedRepo => {
  const t = text(key)
  return { ok: false, message: renderText(t, 'en'), text: t }
}

/** The scp-like SSH form, user@host:path (no scheme). */
const SCP_FORM = /^([^@/:\s]+)@([^/:\s]+):(.*)$/

function sshSegments(user: string, host: string, path: string): string[] | ParsedRepo {
  if (!HOSTS.has(host.toLowerCase())) return fail('website_err_repo_only_github')
  if (user !== 'git')
    return fail('website_err_repo_ssh_form')
  const segments = path.split('/').filter(Boolean)
  if (segments.length !== 2) return fail('website_err_repo_invalid')
  return segments
}

function pathSegments(input: string): string[] | ParsedRepo {
  if (SHORT_FORM.test(input)) return input.split('/')
  const scp = SCP_FORM.exec(input)
  if (scp) return sshSegments(scp[1], scp[2], scp[3])
  if (/^ssh:\/\//i.test(input)) {
    let ssh: URL
    try {
      ssh = new URL(input)
    } catch {
      return fail('website_err_repo_invalid')
    }
    return sshSegments(ssh.username, ssh.hostname, ssh.pathname)
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return fail('website_err_repo_paste')
  }
  if (!HOSTS.has(url.hostname.toLowerCase()))
    return fail('website_err_repo_only_github')
  if (url.protocol !== 'https:') return fail('website_err_repo_https')
  if (url.search || url.hash) return fail('website_err_repo_plain')
  try {
    return url.pathname
      .split('/')
      .filter(Boolean)
      .map((s) => decodeURIComponent(s))
  } catch {
    return fail('website_err_repo_invalid')
  }
}

export function parseGitHubRepo(raw: string): ParsedRepo {
  const input = raw.trim()
  if (!input) return fail('website_err_repo_paste')
  const segments = pathSegments(input)
  if (!Array.isArray(segments)) return segments

  if (segments.length < 2) {
    return fail('website_err_repo_account')
  }
  const [owner, rawRepo, kind, ...rest] = segments
  const repo = rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo
  if (!OWNER.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') {
    return fail('website_err_repo_invalid')
  }
  if (kind === undefined) return { ok: true, owner, repo, branch: null }
  if (kind === 'tree' && rest.length > 0) return { ok: true, owner, repo, branch: rest.join('/') }
  return fail('website_err_repo_inside')
}
