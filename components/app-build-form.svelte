<script lang="ts">
  /**
   * The build contract form, for repos without an ee.json. What it says is
   * stored in the company repo by the server (never in the app's repo).
   * Runtimes come from the server's catalog only (D16).
   *
   * "Let AI fill this out" asks the server (POST /m/website/apps/suggest),
   * which reads the repo through ee's mirror and has the model propose the
   * fields. It fills them, marks what it set, and shows its reasons; the owner
   * edits freely before deploying.
   */
  import { Button, Checkbox, ErrorNotice, Input, Label, NativeSelect, Spinner, shownErrorOf } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import type { ContractSuggestion, SuggestedFields } from '../apps/suggest'
  import { m } from '../ui/m'

  type Fields = Omit<SuggestedFields, 'runtime'> & { runtime: string }
  type Target = { name: string; repo?: string; branch?: string }

  let {
    nodeVersions,
    open = false,
    target,
    initial,
    onsuggested,
  }: {
    nodeVersions: string[]
    open?: boolean
    /** What to read: the app name and (for a new app) its repo + branch; null until picked. */
    target: Target | null
    /** Values to start from (a redeploy's stored contract). */
    initial?: Partial<Fields>
    /** Called with the suggestion once it has filled the fields (e.g. to set the app kind). */
    onsuggested?: (s: ContractSuggestion) => void
  } = $props()

  const defaults = (): Fields => ({
    runtime: nodeVersions[0] ? `node@${nodeVersions[0]}` : 'static',
    install: 'npm install --omit=dev',
    build: '',
    start: 'node index.js',
    portEnv: '',
    health: '/',
    staticDir: '',
    ...initial,
  })

  let useForm = $state(open)
  let fields = $state<Fields>(defaults())
  let aiSet = $state<Partial<Record<keyof Fields, true>>>({})
  let phase = $state<'idle' | 'reading' | 'done' | 'failed'>('idle')
  let result = $state<ContractSuggestion | null>(null)
  let failure = $state<ShownError>({ error: '', agent: null })

  const FAILED = () => m.website_build_ai_failed()

  async function suggest() {
    if (!target) return
    phase = 'reading'
    failure = { error: '', agent: null }
    try {
      const res = await fetch('/m/website/apps/suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(target),
      })
      const body = (await res.json().catch(() => null)) as {
        suggestion?: ContractSuggestion
        error?: string
      } | null
      if (!res.ok || !body?.suggestion) {
        failure = shownErrorOf(body) ?? {
          error: FAILED(),
          agent: null,
        }
        phase = 'failed'
        return
      }
      apply(body.suggestion)
    } catch {
      failure = { error: FAILED(), agent: null }
      phase = 'failed'
    }
  }

  function apply(s: ContractSuggestion) {
    const { runtime, ...rest } = s.fields
    const next: Fields = { ...fields, ...rest, ...(runtime ? { runtime } : {}) }
    const set: Partial<Record<keyof Fields, true>> = {}
    for (const k of Object.keys(next) as (keyof Fields)[]) {
      const suggested = k === 'runtime' ? runtime : s.fields[k]
      if (suggested) set[k] = true
    }
    fields = next
    aiSet = set
    result = s
    useForm = true
    phase = 'done'
    onsuggested?.(s)
  }

  const edited = (k: keyof Fields) => () => {
    if (aiSet[k]) aiSet = { ...aiSet, [k]: undefined }
  }

  const uid = $props.id()
  /** The kit field's extra look: monospace for commands, a sky ring on what the AI set. */
  const fieldClass = (k: keyof Fields, mono = true) =>
    [mono ? 'font-mono' : '', aiSet[k] ? 'border-sky-500 ring-1 ring-sky-500/40' : ''].join(' ')
</script>

<fieldset class="flex flex-col gap-3 rounded-md border border-border p-4">
  <div class="flex flex-wrap items-center gap-3">
    <Button type="button" variant="outline" onclick={suggest} disabled={!target || phase === 'reading'}>
      {#if phase === 'reading'}
        <Spinner aria-hidden="true" />
      {/if}
      {m.website_build_ai_fill()}
    </Button>
    {#if phase === 'reading'}
      <span class="text-xs text-foreground/60" role="status">{m.website_build_ai_reading()}</span>
    {:else if !target}
      <span class="text-xs text-muted-foreground">{m.website_build_pick_repo_first()}</span>
    {:else if phase === 'done'}
      <span class="text-xs text-foreground/60" role="status">{m.website_build_ai_done()}</span>
    {/if}
  </div>
  {#if phase === 'failed'}
    <ErrorNotice
      error={failure.error}
      agent={failure.agent}
      attempted="Letting the AI fill in the build form"
    />
  {/if}
  {#if phase === 'done' && result}
    <div class="flex flex-col gap-1 rounded-md bg-muted/40 p-3 text-xs">
      {#if result.catalogGap}
        <p class="text-sm text-amber-700 dark:text-amber-400">{result.catalogGap}</p>
      {/if}
      {#each result.reasons as r, i (i)}
        <p class="text-foreground/70">{r}</p>
      {/each}
      {#each result.warnings as w, i (i)}
        <p class="text-amber-700 dark:text-amber-400">{w}</p>
      {/each}
      {#if result.filesRead.length > 0}
        <p class="text-muted-foreground">
          {m.website_build_files_read({ files: result.filesRead.join(', ') })}
        </p>
      {/if}
    </div>
  {/if}

  <div class="flex items-center gap-2">
    <Checkbox id={`${uid}-useForm`} name="useForm" bind:checked={useForm} />
    <Label for={`${uid}-useForm`}>{m.website_build_use_form()}</Label>
  </div>
  {#if useForm}
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="flex min-w-0 flex-col gap-1.5">
        <Label for={`${uid}-runtime`}>{m.website_build_runtime()}</Label>
        <NativeSelect
          containerClass="w-full"
          id={`${uid}-runtime`}
          name="runtime"
          bind:value={fields.runtime}
          onchange={edited('runtime')}
          data-ai-set={aiSet.runtime ? 'true' : undefined}
          class={fieldClass('runtime', false)}
        >
          {#each nodeVersions as v (v)}
            <option value={`node@${v}`}>{m.website_build_node_version({ version: v })}</option>
          {/each}
          <option value="static">{m.website_build_static_files()}</option>
        </NativeSelect>
      </div>
      <div class="flex min-w-0 flex-col gap-1.5">
        <Label for={`${uid}-health`}>{m.website_build_health_path()}</Label>
        <Input
          dictation={false}
          id={`${uid}-health`}
          name="health"
          bind:value={fields.health}
          oninput={edited('health')}
          data-ai-set={aiSet.health ? 'true' : undefined}
          class={fieldClass('health', false)}
        />
      </div>
      <div class="flex min-w-0 flex-col gap-1.5">
        <Label for={`${uid}-install`}>{m.website_build_install()}</Label>
        <Input
          dictation={false}
          id={`${uid}-install`}
          name="install"
          bind:value={fields.install}
          oninput={edited('install')}
          data-ai-set={aiSet.install ? 'true' : undefined}
          class={fieldClass('install')}
        />
      </div>
      <div class="flex min-w-0 flex-col gap-1.5">
        <Label for={`${uid}-build`}>{m.website_build_build_optional()}</Label>
        <Input
          dictation={false}
          id={`${uid}-build`}
          name="build"
          placeholder="npm run build"
          bind:value={fields.build}
          oninput={edited('build')}
          data-ai-set={aiSet.build ? 'true' : undefined}
          class={fieldClass('build')}
        />
      </div>
      <div class="flex min-w-0 flex-col gap-1.5">
        <Label for={`${uid}-start`}>{m.website_build_start()}</Label>
        <Input
          dictation={false}
          id={`${uid}-start`}
          name="start"
          bind:value={fields.start}
          oninput={edited('start')}
          data-ai-set={aiSet.start ? 'true' : undefined}
          class={fieldClass('start')}
        />
      </div>
      <div class="flex min-w-0 flex-col gap-1.5">
        <Label for={`${uid}-portEnv`}>{m.website_build_port_optional()}</Label>
        <Input
          dictation={false}
          id={`${uid}-portEnv`}
          name="portEnv"
          placeholder={m.website_build_port_placeholder()}
          bind:value={fields.portEnv}
          oninput={edited('portEnv')}
          data-ai-set={aiSet.portEnv ? 'true' : undefined}
          class={fieldClass('portEnv')}
        />
      </div>
      <div class="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
        <Label for={`${uid}-staticDir`}>{m.website_build_static_dir()}</Label>
        <Input
          dictation={false}
          id={`${uid}-staticDir`}
          name="staticDir"
          placeholder="dist"
          bind:value={fields.staticDir}
          oninput={edited('staticDir')}
          data-ai-set={aiSet.staticDir ? 'true' : undefined}
          class={fieldClass('staticDir')}
        />
      </div>
    </div>
    <p class="text-xs text-muted-foreground">
      {m.website_build_commands_hint()}
    </p>
  {/if}
</fieldset>
