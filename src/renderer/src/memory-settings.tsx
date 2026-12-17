import { tr } from '@shared/i18n'
import { useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { Memory } from '@shared/schema'
import { FieldGroup } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Async, Icon, Row, Select } from './controls'
import { call, run, openChat, time, room } from './state'

function Memories() {
  const { codex } = room().data

  if (codex.status !== 'ready') {
    return <p className="text-muted-foreground">{tr('Sign in with ChatGPT to manage memories.')}</p>
  }

  return <MemoryEditor key={codex.accountEpoch} />
}

function MemoryEditor() {
  const { data, owner } = room()
  const { accountEpoch } = data.codex

  const [query, setQuery] = useState('')
  const [only, setOnly] = useState(false)

  const [text, setText] = useState('')
  const [target, setTarget] = useState((owner.kind === 'bot' ? 'Bot:' : 'Group:') + owner.id)
  const [existing, setExisting] = useState<Memory>()
  const [always, setAlways] = useState(false)

  const projects = new Set(data.profiles.map((profile) => profile.folder).filter(Boolean))

  // Keep saved project memories editable after the last bot unlinks its folder.
  for (const memory of data.memories) {
    if (memory.scope === 'Project') {
      projects.add(memory.target)
    }
  }

  const options: [string, string][] = [
    ['Global:', tr('Global')],
    ...data.profiles.map((profile): [string, string] => [
      (profile.kind === 'group' ? 'Group:' : 'Bot:') + profile.id,
      tr(profile.kind === 'group' ? 'Group' : 'Bot') + ' · ' + profile.name,
    ]),
    ...[...projects].map((p): [string, string] => ['Project:' + p, tr('Project') + ' · ' + p]),
  ]

  // The first colon separates the scope from the target. A Windows drive letter can add another.
  const scope = target.split(':')[0] as Memory['scope']
  const id = target.slice(scope.length + 1)

  const rows = data.memories.filter(
    (memory) =>
      (!only || (memory.target === id && memory.scope === scope)) &&
      memory.text.toLowerCase().includes(query.toLowerCase()),
  )

  function resetEditor() {
    setExisting(undefined)
    setAlways(false)
    setText('')
  }

  async function saveMemory() {
    await call('saveMemory', {
      accountEpoch,
      memory: {
        id: existing?.id ?? crypto.randomUUID(),
        scope,
        target: id,
        text,
        always,
        source: existing?.source ?? 'Manual',
        time: Date.now(),
      },
    })

    resetEditor()
  }

  return (
    <>
      <FieldGroup className="gap-3">
        <Row title={tr('Memory scope')}>
          <Select label={tr('Scope')} value={target} options={options} onChange={setTarget} />
        </Row>
        <Textarea
          placeholder={tr('What should {name} remember?', { name: owner.name })}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex items-center justify-end gap-2">
          <label className="mr-auto flex items-center gap-2 text-xs">
            <Switch checked={always} onCheckedChange={setAlways} />
            {tr('Always include in this scope')}
          </label>
          {existing && (
            <Button variant="outline" onClick={resetEditor}>
              {tr('Cancel')}
            </Button>
          )}
          <Async disabled={!text.trim()} onClick={saveMemory}>
            {existing ? tr('Save changes') : tr('Add memory')}
          </Async>
        </div>
      </FieldGroup>
      <div className="flex items-center gap-3">
        <Input
          type="search"
          placeholder={tr('Search memories')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="flex shrink-0 items-center gap-2 text-xs">
          <Switch checked={only} onCheckedChange={setOnly} />
          {tr('Selected scope only')}
        </label>
      </div>
      {rows.map((m) => (
        <section key={m.id} className="flex flex-col gap-1 border-b pb-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="flex-1 truncate">
              {options.find((v) => v[0] === m.scope + ':' + m.target)?.[1]} ·{' '}
              {m.source === 'Manual' ? (
                tr('Manual')
              ) : (
                <button
                  className="text-primary hover:underline"
                  onClick={() =>
                    run(call('sourceThread', m.source), (thread) => run(openChat(thread, m.source)))
                  }
                >
                  {tr('From chat')}
                </button>
              )}{' '}
              · {time(m.time)}
              {m.always ? ' · ' + tr('Always included') : ''}
            </span>
            <Icon
              label={tr('Edit')}
              icon={Pencil}
              onClick={() => {
                setTarget(m.scope + ':' + m.target)
                setExisting(m)
                setAlways(!!m.always)
                setText(m.text)
              }}
            />
            <Icon
              label={tr('Delete')}
              icon={Trash2}
              onClick={() => run(call('forget', { accountEpoch, id: m.id }))}
            />
          </div>
          <p className="wrap-anywhere select-text">{m.text}</p>
        </section>
      ))}
      {data.memories.some((memory) => memory.target === id && scope === memory.scope) && (
        <Button
          variant="destructive"
          onClick={() => {
            if (confirm(tr('Clear all memories for the selected scope?'))) {
              run(call('clearMemory', { accountEpoch, scope, target: id }))
            }
          }}
        >
          {tr('Clear selected scope')}
        </Button>
      )}
    </>
  )
}

export { Memories }
