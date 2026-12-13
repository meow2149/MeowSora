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
import { BotPicker } from './profiles'

function Assignment({ kind, id }: { kind: 'skills' | 'servers'; id: string }) {
  const bots = useApp((s) => snapshot(s).profiles).filter((p) => p.kind === 'bot')

  const [selected, setSelected] = useState<string[]>()

  const assigned = bots.filter((bot) => bot[kind].includes(id)).map((p) => p.id)

  return (
    <>
      <Button size="sm" variant="outline" className="self-start" onClick={() => setSelected(assigned)}>
        {tr('Assign to bots')} · {assigned.length}
      </Button>
      {selected && (
        <Modal title={tr('Assign to bots')} close={() => setSelected(undefined)}>
          <BotPicker bots={bots} selected={selected} change={setSelected} />
          <Async
            onClick={async () => {
              await call('assign', {
                kind,
                id,
                bots: selected,
              })
              setSelected(undefined)
              toast.success(tr('Assignments saved'))
            }}
          >
            {tr('Save assignments')}
          </Async>
        </Modal>
      )}
    </>
  )
}

function Skills() {
  const list = useApp((s) => snapshot(s).skills)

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
            disabled={!src}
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
      <p className="text-xs text-muted-foreground">
        {tr('Assign a skill to a bot, then type / in a chat to use it.')}
      </p>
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
            <Assignment id={s.id} kind="skills" />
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
      {!list.length && <Blank title={tr('No installed skills')} />}
    </>
  )
}

function Servers() {
  const list = useApp((s) => snapshot(s).servers)

  const [form, setForm] = useState(!list.length)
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
              'Supports stdio, Streamable HTTP, environment variables, headers and OAuth. Browser access requires your own Playwright MCP installation.',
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
            <Assignment id={s.id} kind="servers" />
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

export { Skills, Servers }
