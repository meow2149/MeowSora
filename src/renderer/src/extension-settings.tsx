import { snapshot, call, run, useApp } from './state'
import { tr } from '@shared/i18n'
import { useState } from 'react'
import { FolderOpen, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { FieldGroup } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Async, Icon, Modal, Row, Blank } from './controls'
import { cn } from 'cn'

function Extensions() {
  const [section, setSection] = useState<'Skills' | 'MCP'>('Skills')
  const [search, setSearch] = useState('')
  const filter = search.trim().toLowerCase()

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label={tr('Extensions')} className="flex items-center gap-1 rounded-xl bg-surface p-1">
          {(['Skills', 'MCP'] as const).map((name) => (
            <button
              key={name}
              aria-current={name === section ? 'page' : undefined}
              className={cn(
                'h-7 rounded-lg px-4 text-sm font-medium',
                section === name ? 'bg-selected' : 'text-muted-foreground hover:bg-accent',
              )}
              onClick={() => {
                setSection(name)
                setSearch('')
              }}
            >
              {tr(name)}
            </button>
          ))}
        </nav>
        <Input
          type="search"
          className="ml-auto w-48 rounded-full"
          aria-label={tr('Search extensions')}
          placeholder={tr('Search extensions')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Async variant="outline" onClick={() => call('refreshExtensions', null)}>
          <RefreshCw /> {tr('Refresh')}
        </Async>
      </div>
      <p className="text-sm text-muted-foreground">
        {tr('All bots in MeowSora can use enabled extensions.')}
      </p>
      {section === 'Skills' ? <Skills filter={filter} /> : <Servers filter={filter} />}
    </>
  )
}

function Skills({ filter }: { filter: string }) {
  const skills = useApp((s) => snapshot(s).skills)
  const list = skills.filter((skill) =>
    [skill.name, skill.description, skill.source].some((text) => text.toLowerCase().includes(filter)),
  )

  const [src, setSource] = useState('')
  const [view, setView] = useState<{ name: string; body: string }>()

  return (
    <>
      <Row title={tr('Skill source')}>
        <div className="flex gap-2">
          <Input
            placeholder={tr('GitHub folder, SKILL.md URL or local folder')}
            value={src}
            onChange={(e) => setSource(e.target.value)}
          />
          <Icon
            icon={FolderOpen}
            label={tr('Choose folder')}
            onClick={() =>
              run(call('pick', 'skill'), ([v]) => {
                if (v) {
                  setSource(v)
                }
              })
            }
          />
          <Async
            disabled={!src.trim()}
            onClick={async () => {
              const name = await call('skill', { source: src.trim() })

              setSource('')
              toast.success(tr('Installed {name}', { name }))
            }}
          >
            {tr('Install')}
          </Async>
        </div>
      </Row>
      {view && (
        <Modal title={view.name + ' · SKILL.md'} close={() => setView(undefined)}>
          <pre className="max-h-[60vh] overflow-auto text-xs whitespace-pre-wrap wrap-anywhere select-text">
            {view.body}
          </pre>
        </Modal>
      )}
      <p className="text-xs text-muted-foreground">{tr('Type / in a chat to use a skill.')}</p>
      {list.map((s) => (
        <section className="flex flex-col gap-2 border-t pt-3" key={s.id}>
          <div className="flex items-center gap-2">
            <b className="flex-1 font-medium">{s.name}</b>
            <Switch
              aria-label={tr('Enable {name}', { name: s.name })}
              checked={s.enabled}
              onCheckedChange={() => run(call('toggleSkill', s.id))}
            />
            <Icon
              icon={RefreshCw}
              label={tr('Update')}
              onClick={() =>
                run(call('skill', { source: s.source, id: s.id }), () => toast.success(tr('Skill updated')))
              }
            />
            <Icon
              icon={Trash2}
              label={tr('Uninstall')}
              onClick={() => {
                if (confirm(tr('Uninstall {name}?', { name: s.name }))) {
                  run(call('deleteSkill', s.id))
                }
              }}
            />
          </div>
          <p className="text-sm select-text">{s.description}</p>
          <button
            className="truncate text-left text-xs text-muted-foreground hover:underline"
            onClick={() => run(call('open', { target: s.path, action: 'file' }))}
          >
            {s.source}
          </button>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() => run(call('skillText', s.id), (body) => setView({ name: s.name, body }))}
            >
              {tr('View skill')}
            </Button>
          </div>
        </section>
      ))}
      {!list.length && <Blank title={tr(filter ? 'No matching extensions' : 'No installed skills')} />}
    </>
  )
}

function Servers({ filter }: { filter: string }) {
  const servers = useApp((s) => snapshot(s).servers)
  const list = servers.filter((server) =>
    [server.name, ...server.tools, ...server.resources].some((text) => text.toLowerCase().includes(filter)),
  )

  const [form, setForm] = useState(!servers.length)
  const [name, setName] = useState('')
  const [json, setJson] = useState('')
  const [id, setId] = useState('')

  function reset() {
    setForm(false)
    setJson('')
    setName('')
    setId('')
  }

  return (
    <>
      {form ? (
        <FieldGroup className="gap-3">
          <Row title={tr('Server name')}>
            <Input
              placeholder={tr('Required for a single server')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Row>
          <Row title={tr('Server configuration')}>
            <Textarea
              className="min-h-28 font-mono text-xs"
              placeholder={
                id
                  ? tr('Edit server settings')
                  : tr('Paste a command or URL configuration as JSON, or import an mcpServers object')
              }
              value={json}
              onChange={(e) => setJson(e.target.value)}
            />
          </Row>
          <p className="text-xs text-muted-foreground">
            {id &&
              tr('Blank protected values keep their existing contents. Delete a key to remove it.') + ' '}
            {tr(
              'Use command for stdio or url for Streamable HTTP. Reference environment variables with env_vars, env_http_headers or bearer_token_env_var. Do not paste secrets.',
            )}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={reset}>
              {tr('Cancel')}
            </Button>
            <Async
              disabled={!json.trim()}
              onClick={async () => {
                await call('server', {
                  id,
                  name,
                  config: json,
                })
                reset()
              }}
            >
              {tr('Save')}
            </Async>
          </div>
        </FieldGroup>
      ) : (
        <Button className="self-start" variant="outline" onClick={() => setForm(true)}>
          <Plus />
          {tr('Add server')}
        </Button>
      )}
      {!form && !list.length && <Blank title={tr(filter ? 'No matching extensions' : 'No servers')} />}
      {!form &&
        list.map((s) => (
          <section key={s.id} className="flex flex-col gap-2 border-t pt-3">
            <div className="flex items-center gap-2">
              <b className="flex-1 font-medium">{s.name}</b>
              <Badge variant="secondary">{s.enabled ? tr(s.status) : tr('Disabled')}</Badge>
              <Switch
                aria-label={tr('Enable {name}', { name: s.name })}
                checked={s.enabled}
                onCheckedChange={() => run(call('toggleServer', s.id))}
              />
            </div>
            <div className="flex items-center gap-1">
              <span className="flex-1 text-xs text-muted-foreground">
                {s.transport === 'http' ? 'Streamable HTTP' : 'stdio'}
              </span>
              {s.enabled && s.transport === 'http' && (
                <Async variant="outline" onClick={() => call('loginServer', s.id)}>
                  {tr('Authorize')}
                </Async>
              )}
              <Async
                disabled={!s.enabled}
                variant="outline"
                onClick={async () => {
                  await call('testServer', s.id)
                  toast.success(tr('Connected to {name}', { name: s.name }))
                }}
              >
                {s.status === 'Connected' ? tr('Reconnect') : tr('Connect')}
              </Async>
              <Icon
                icon={Pencil}
                label={tr('Edit')}
                onClick={() =>
                  run(call('serverConfig', s.id), (value) => {
                    setId(s.id)
                    setName(s.name)
                    setJson(value)
                    setForm(true)
                  })
                }
              />
              <Icon
                icon={Trash2}
                label={tr('Remove')}
                onClick={() => {
                  if (confirm(tr('Remove {name}?', { name: s.name }))) {
                    run(call('deleteServer', s.id))
                  }
                }}
              />
            </div>
            {s.tools.length + s.resources.length > 0 && (
              <details className="text-xs leading-5 text-muted-foreground">
                <summary>
                  {tr('{tools} tools, {resources} resources', {
                    tools: s.tools.length,
                    resources: s.resources.length,
                  })}
                </summary>
                {[...s.tools, ...s.resources].map((v, i) => (
                  <div key={i} className="break-all select-text">
                    {v}
                  </div>
                ))}
              </details>
            )}
          </section>
        ))}
    </>
  )
}

export { Extensions }
