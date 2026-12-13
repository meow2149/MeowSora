import { snapshot, call, patch, refresh, run, useApp } from './state'
import { tr } from '@shared/i18n'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ArrowLeft, Search, Plug, Plus, RefreshCw, Trash2, X, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldGroup } from '@/components/ui/field'
import type { Connection, Catalog } from '@shared/schema'
import { Async, Icon, Row, Select, modelOptions } from './controls'

const custom = [
  ['Compatible API', 'https://api.example.com/v1'],
  ['Ollama', 'http://localhost:11434/v1'],
  ['LM Studio', 'http://localhost:1234/v1'],
]

function aliases(provider: Catalog) {
  if (provider.id === 'openai') {
    return tr('ChatGPT subscription or API key')
  }
  if (provider.id === 'openai-codex') {
    return tr('Codex · ChatGPT sign-in')
  }

  return provider.oauth ? tr('Sign in') : tr('API key')
}

function customName(name: string) {
  return name === 'Compatible API' ? tr('OpenAI-compatible API') : name
}

const popular = ['openai', 'openai-codex', 'anthropic', 'openrouter', 'google', 'deepseek', 'xai']

function ProviderBack({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Icon icon={ArrowLeft} label={tr('Back')} onClick={onClick} />
      <h3 className="truncate text-sm font-semibold">{title}</h3>
    </div>
  )
}

function Connections() {
  const { connections, prefs } = useApp(snapshot)
  const loginEvent = useApp((s) => s.login)

  const [catalog, setCatalog] = useState<Catalog[]>([])
  const [filter, setFilter] = useState('')
  const [adding, setAdding] = useState(!connections.length)

  const [draft, setDraft] = useState<Connection>()
  const [token, setToken] = useState('')
  const [modelId, setModelId] = useState('')
  const [availableModels, setAvailableModels] = useState<string[]>([])

  const [signingIn, setSigningIn] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [answer, setAnswer] = useState('')

  useEffect(() => run(call('catalog', null), setCatalog), [])

  const loginId = signingIn ? draft?.id : undefined
  const login = loginEvent?.id === loginId ? loginEvent : undefined

  useEffect(() => {
    if (!loginId) {
      return
    }

    // A null answer cancels the pending sign-in when the editor closes or switches providers.
    return () => run(call('answer', { id: loginId, value: null }))
  }, [loginId])

  function start(connection?: Connection) {
    setToken('')
    setAnswer('')
    setModelId('')
    setAvailableModels(catalog.find((p) => p.id === connection?.provider)?.models ?? [])
    setDraft(connection)
    patch({ login: undefined })
    setFilter('')
    setSignedIn(!!connection && connections.some((existing) => existing.id === connection.id))
  }

  function disconnect(id: string) {
    const warning = tr(
      'Disconnect this provider and remove its credentials? Chats using its models will stop until you choose a replacement.',
    )

    if (!confirm(warning)) {
      return
    }

    run(call('disconnect', id), () => {
      if (connections.length === 1) {
        setAdding(true)
      }
    })
  }

  if (!draft && !adding) {
    return (
      <>
        <Row title={tr('Default model')}>
          <Select
            label={tr('Default model')}
            value={prefs.model}
            options={modelOptions(connections)}
            onChange={(model) => {
              if (
                !prefs.model ||
                model.split(':')[0] === prefs.model.split(':')[0] ||
                confirm(
                  tr(
                    'Change default provider? Chats using this default may send previous messages, relevant memories and files to the new provider.',
                  ),
                )
              ) {
                run(call('settings', { ...prefs, model }))
              }
            }}
          />
        </Row>
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{tr('Connections')}</h3>
          <Button variant="outline" onClick={() => setAdding(true)}>
            <Plus data-icon="inline-start" />
            {tr('Add provider')}
          </Button>
        </div>
        {connections.map((connection) => (
          <div className="flex items-center gap-3 rounded-xl border p-3" key={connection.id}>
            <Plug className="size-4 text-muted-foreground" />
            <button className="min-w-0 flex-1 text-left" onClick={() => start(connection)}>
              <div className="font-medium">{connection.name}</div>
              <p className="truncate text-xs text-muted-foreground">{connection.models.join(', ')}</p>
            </button>
            <Button size="sm" variant="outline" onClick={() => start(connection)}>
              {tr('Edit')}
            </Button>
            <Icon label={tr('Disconnect')} icon={Trash2} onClick={() => disconnect(connection.id)} />
          </div>
        ))}
      </>
    )
  }

  function back() {
    start()
    setAdding(false)
  }

  if (!draft) {
    return (
      <>
        {connections.length > 0 && <ProviderBack title={tr('Add provider')} onClick={back} />}
        <InputGroup>
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={tr('Search providers')}
            placeholder={tr('Search providers')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </InputGroup>
        <div className="flex flex-col gap-2">
          {custom
            .filter(([n]) => customName(n).toLowerCase().includes(filter.trim().toLowerCase()))
            .map(([name, url]) => (
              <Button
                className="justify-start"
                variant="outline"
                key={name}
                onClick={() =>
                  start({
                    id: crypto.randomUUID(),
                    name: name === 'Compatible API' ? tr('Compatible API') : name,
                    provider: 'custom',
                    auth: name === 'Compatible API' ? 'key' : 'local',
                    baseUrl: name === 'Compatible API' ? '' : url,
                    models: [],
                    vision: false,
                    window: 32768,
                  })
                }
              >
                <Plus data-icon="inline-start" />
                {customName(name)}
              </Button>
            ))}
        </div>
        <div className="flex flex-col gap-0.5">
          {!catalog.length && <span>{tr('Loading model catalog…')}</span>}
          {[...catalog]
            .sort((a, b) => (popular.indexOf(a.id) + 1 || 99) - (popular.indexOf(b.id) + 1 || 99))
            .filter((p) =>
              (p.name + ' ' + p.id + ' ' + aliases(p)).toLowerCase().includes(filter.trim().toLowerCase()),
            )
            .map((p) => (
              <button
                className="flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted"
                key={p.id}
                onClick={() =>
                  start({
                    id: crypto.randomUUID(),
                    provider: p.id,
                    auth: p.oauth ? 'oauth' : 'key',
                    baseUrl: '',
                    name: p.name,
                    models: [],
                    vision: false,
                    window: 32768,
                  })
                }
              >
                <span className="min-w-0 flex-1 truncate font-medium" title={p.name}>
                  {p.name}
                </span>
                <span className="text-xs text-muted-foreground">{aliases(p)}</span>
                <Plus className="size-4 text-muted-foreground" />
              </button>
            ))}
        </div>
      </>
    )
  }

  const connection = draft
  const native = catalog.find((entry) => entry.id === connection.provider)
  const existing = connections.some((entry) => entry.id === connection.id)

  function update(changes: Partial<Connection>) {
    setDraft({ ...connection, ...changes })
  }

  const models = [...new Set([...(modelId.trim() ? [modelId.trim()] : []), ...draft.models])]

  const input = {
    value: { ...draft, models },
    key: token,
  }

  const invalid =
    signingIn ||
    !models.length ||
    !draft.name.trim() ||
    (draft.auth === 'oauth' && !signedIn) ||
    (draft.auth === 'key' && !existing && !token) ||
    (draft.provider === 'custom' && !draft.baseUrl)

  const loginUrl = login?.url
  const fallback = login?.ask && !!loginUrl && !login.options

  function addModel() {
    if (modelId.trim()) {
      update({ models: [...new Set([...connection.models, modelId.trim()])] })
    }

    setModelId('')
  }

  const options: [string, string][] = []

  if (native?.oauth) {
    options.push(['oauth', tr('Sign in with account')])
  }
  if (draft.provider !== 'openai-codex') {
    options.push(['key', tr('API key')])
  }
  if (!native) {
    options.push(['local', tr('No authentication')])
  }

  const signInLabel =
    connection.provider === 'openai'
      ? tr('Sign in with ChatGPT')
      : tr('Sign in with {name}', { name: connection.name })

  const loginText = login?.text ?? ''

  const instructions = loginText.startsWith('Enter code ')
    ? tr('Enter code {code}', { code: loginText.slice(11) })
    : tr(loginText)

  async function signIn() {
    setAnswer('')
    setSigningIn(true)

    try {
      const models = await call('login', {
        id: connection.id,
        provider: connection.provider,
      })

      if (models.length) {
        setAvailableModels(models)
      }

      setSignedIn(true)
      toast.success(tr('Signed in'))
    } catch (error) {
      if (!(error instanceof Error && error.message === 'Sign-in cancelled.')) {
        throw error
      }
    } finally {
      setAnswer('')
      setSigningIn(false)
      patch({ login: undefined })
    }
  }

  return (
    <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col">
      <div className="px-5 pb-2">
        <ProviderBack
          title={existing ? tr('Edit connection') : tr('Connection details')}
          onClick={() => (existing ? back() : start())}
        />
      </div>
      <FieldGroup className="min-h-0 flex-1 gap-4 overflow-y-auto px-6 pt-1 pb-5">
        <Row title={tr('Connection name')}>
          <Input
            value={draft.name}
            aria-label={tr('Connection name')}
            onChange={(e) => update({ name: e.target.value })}
          />
        </Row>
        {draft.provider === 'custom' && (
          <Row title={tr('Base URL')}>
            <Input
              placeholder="https://example.com/v1"
              aria-label={tr('Base URL')}
              disabled={existing}
              value={draft.baseUrl}
              onChange={(e) => update({ baseUrl: e.target.value.trim() })}
            />
          </Row>
        )}
        <Row title={tr('Authentication')}>
          <Select
            label={tr('Authentication')}
            options={options}
            disabled={existing || signingIn}
            value={draft.auth}
            onChange={(v) => update({ auth: v as Connection['auth'] })}
          />
        </Row>
        {draft.auth === 'key' && (
          <Row title={tr('API key')}>
            <Input
              type="password"
              aria-label={tr('API key')}
              autoComplete="off"
              placeholder={existing ? tr('Leave blank to keep current key') : tr('Enter API key')}
              value={token}
              onChange={(e) => setToken(e.target.value.trim())}
            />
          </Row>
        )}
        {draft.auth === 'oauth' && (
          <>
            {!signingIn && (
              <Async variant="outline" onClick={signIn}>
                <ExternalLink data-icon="inline-start" />
                {signedIn ? tr('Sign in again') : signInLabel}
              </Async>
            )}
            {signedIn && !signingIn && (
              <p className="text-sm text-muted-foreground">
                {existing
                  ? tr('Signed in.')
                  : tr('Signed in. Choose a model and save the connection to start chatting.')}
              </p>
            )}
            {signingIn && (
              <div className="flex items-center justify-between gap-2" role="status">
                <span>{login ? tr('Waiting for sign-in…') : tr('Starting sign-in…')}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => run(call('answer', { id: draft.id, value: null }))}
                >
                  {tr('Cancel sign-in')}
                </Button>
              </div>
            )}
            {signingIn && login && (
              <div className="flex flex-col gap-2 text-sm select-text">
                <p>
                  {fallback
                    ? tr('Finish signing in in your browser. This window will update automatically.')
                    : instructions}
                </p>
                {loginUrl && (
                  <Button
                    variant="outline"
                    onClick={() => run(call('open', { action: 'url', target: loginUrl }))}
                  >
                    {tr('Open browser')}
                  </Button>
                )}
                {login.ask && (
                  <details open={!fallback} className="flex flex-col gap-2">
                    <summary
                      className={fallback ? 'cursor-pointer text-xs text-muted-foreground' : 'hidden'}
                    >
                      {tr('Browser didn’t return? Paste the callback manually')}
                    </summary>
                    {fallback && (
                      <p className="my-2 text-xs text-muted-foreground">
                        {login.text.startsWith('Enter code ')
                          ? tr('Enter code {code}', { code: login.text.slice(11) })
                          : tr(login.text)}
                      </p>
                    )}
                    {login.options ? (
                      <Select
                        label={tr('Choose')}
                        value={answer}
                        options={[
                          ['', tr('Select')],
                          ...login.options.map((o): [string, string] => [o.id, o.label]),
                        ]}
                        onChange={setAnswer}
                      />
                    ) : (
                      <Input
                        aria-label={tr('Authorization response')}
                        autoComplete="off"
                        type="password"
                        value={answer}
                        onChange={(e) => setAnswer(e.target.value)}
                      />
                    )}
                    <Button
                      disabled={!answer.trim()}
                      onClick={() =>
                        run(call('answer', { id: draft.id, value: answer }), () => setAnswer(''))
                      }
                    >
                      {fallback ? tr('Submit callback') : tr('Continue')}
                    </Button>
                  </details>
                )}
              </div>
            )}
          </>
        )}
        <Row title={tr('Models')}>
          <div className="flex items-center gap-2">
            <Input
              aria-label={tr('Model ID')}
              placeholder={tr('Enter or select a model ID')}
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  addModel()
                }
              }}
            />
            <Async
              variant="outline"
              onClick={async () => {
                const result = await call('models', input)

                setAvailableModels(result)
                toast.success(tr('{count} models found', { count: result.length }))
              }}
            >
              <RefreshCw data-icon="inline-start" />
              {tr('Fetch')}
            </Async>
            <Button disabled={!modelId.trim()} variant="outline" onClick={addModel}>
              {tr('Add')}
            </Button>
          </div>
        </Row>
        {availableModels.length > 0 && (
          <Select
            label={tr('Available models')}
            value=""
            options={[
              [
                '',
                tr(
                  draft.auth === 'oauth' && signedIn
                    ? '{count} account models'
                    : '{count} catalog models · access unverified',
                  { count: availableModels.length },
                ),
              ],
              ...availableModels.map((m): [string, string] => [m, m]),
            ]}
            onChange={(v) => {
              if (v) {
                update({ models: [...new Set([...draft.models, v])] })
              }
            }}
          />
        )}
        {!!draft.models.length && (
          <div className="flex flex-wrap gap-2">
            {draft.models.map((m) => (
              <Button
                variant="secondary"
                className="max-w-full"
                size="sm"
                key={m}
                onClick={() => update({ models: draft.models.filter((x) => x !== m) })}
              >
                <span className="truncate">{m}</span>
                <X />
              </Button>
            ))}
          </div>
        )}
        {draft.provider === 'custom' && (
          <>
            <Row title={tr('Context window')}>
              <Input
                type="number"
                value={draft.window}
                onChange={(e) => update({ window: Number(e.target.value) })}
              />
            </Row>
            <label className="flex items-center gap-2">
              <Checkbox checked={draft.vision} onCheckedChange={(v) => update({ vision: v === true })} />
              {tr('Model supports images')}
            </label>
          </>
        )}
        <p className="text-xs leading-5 text-muted-foreground">
          {tr(
            'Messages and relevant files go to this provider. Bots can modify files and run commands with your account’s access.',
          )}
        </p>
      </FieldGroup>
      <div className="flex shrink-0 justify-end gap-2 border-t px-6 py-4">
        <Async
          variant="outline"
          disabled={invalid}
          onClick={async () => toast.success(tr(await call('test', input)))}
        >
          {tr('Test connection')}
        </Async>
        <Async
          disabled={invalid}
          onClick={async () => {
            await call('connect', input)
            await refresh()
            toast.success(tr('Connection saved'))
            back()
          }}
        >
          {tr('Save connection')}
        </Async>
      </div>
    </div>
  )
}

export { Connections }
