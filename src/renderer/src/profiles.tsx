import { snapshot, call, description, patch, useApp, refresh, showProfile, run, edit } from './state'
import { tr } from '@shared/i18n'
import { useRef, useState } from 'react'
import { Dices, FolderOpen, ImagePlus, X, Plus, ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldGroup } from '@/components/ui/field'
import type { Profile } from '@shared/schema'
import { newProfile } from '@shared/schema'
import { EXPRESSIONS, SHAPES } from '@meowsora/bloub'
import { avatarColors, randomAvatar } from '@shared/avatar'
import { Face, ProfileFace } from './face'
import { Async, Modal, Row, Select, Icon, modelOptions } from './controls'

type ProfileFormProps = {
  initial: Profile
  finish?: (bot?: Profile) => void
}

function create(kind: 'bot' | 'group') {
  const editor = newProfile(kind)

  if (kind === 'group') {
    editor.members = ['main']
    editor.lead = 'main'
  }

  edit(editor)
}

function BotPicker({
  bots,
  selected,
  change,
  createBot,
}: {
  bots: Profile[]
  selected: string[]
  change: (ids: string[]) => void
  createBot?: () => void
}) {
  const [query, setQuery] = useState('')
  const [assignedOnly, setAssignedOnly] = useState(false)
  const [page, setPage] = useState(0)

  const visible = bots.filter(
    (bot) =>
      (!assignedOnly || selected.includes(bot.id)) &&
      (bot.name + ' ' + description(bot)).toLowerCase().includes(query.trim().toLowerCase()),
  )

  const limit = 24
  const last = Math.max(0, Math.ceil(visible.length / limit) - 1)
  const index = Math.min(page, last)

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{tr('Members')}</span>
        <button
          aria-pressed={assignedOnly}
          className={cn(
            'ml-auto rounded-lg px-2 py-1 text-xs hover:bg-muted',
            assignedOnly ? 'bg-selected text-primary' : 'text-muted-foreground',
          )}
          onClick={() => {
            setAssignedOnly(!assignedOnly)
            setPage(0)
          }}
        >
          {assignedOnly ? tr('Show all') : tr('{count} selected', { count: selected.length })}
        </button>
        {createBot && (
          <Button size="sm" variant="outline" onClick={createBot}>
            <Plus data-icon="inline-start" />
            {tr('New bot')}
          </Button>
        )}
      </div>
      <Input
        type="search"
        aria-label={tr('Find bots')}
        placeholder={tr('Search by name or role')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setPage(0)
        }}
      />
      <div className="max-h-44 overflow-y-auto rounded-xl border p-1" key={index + query + assignedOnly}>
        {visible.slice(index * limit, (index + 1) * limit).map((b) => {
          const checked = selected.includes(b.id)

          return (
            <label
              key={b.id}
              className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted"
            >
              <Face value={b.avatar} size={30} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium" title={b.name}>
                  {b.name}
                </span>
                {b.description && (
                  <span className="truncate text-xs text-muted-foreground">{description(b)}</span>
                )}
              </span>
              <Checkbox
                aria-label={b.name}
                checked={checked}
                onCheckedChange={() =>
                  change(checked ? selected.filter((id) => id !== b.id) : [...selected, b.id])
                }
              />
            </label>
          )
        })}
        {!visible.length && (
          <p className="p-3 text-center text-sm text-muted-foreground">
            {assignedOnly ? tr('No selected bots match.') : tr('No bots found.')}
          </p>
        )}
      </div>
      {last > 0 && (
        <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
          {tr('{count} bots · Page {page} of {pages}', {
            count: visible.length,
            page: index + 1,
            pages: last + 1,
          })}
          <Icon
            label={tr('Previous bots')}
            icon={ChevronLeft}
            disabled={!index}
            onClick={() => setPage(index - 1)}
          />
          <Icon
            label={tr('Next bots')}
            icon={ChevronRight}
            disabled={index === last}
            onClick={() => setPage(index + 1)}
          />
        </div>
      )}
    </div>
  )
}

function avatarLabel(id: string) {
  const name = id === 'neutral' ? 'Calm' : id[0].toUpperCase() + id.slice(1)

  return tr(name)
}

function ProfileForm({ initial, finish }: ProfileFormProps) {
  const data = useApp(snapshot)
  const nameInput = useRef<HTMLInputElement>(null)

  const [child, setChild] = useState<Profile>()
  const [draft, setProfile] = useState(initial)
  const [custom, setCustom] = useState(false)

  const existing = data.profiles.some((profile) => profile.id === draft.id)
  const group = draft.kind === 'group'

  const editTitle = group ? 'Edit group' : 'Edit bot'
  const newTitle = group ? 'New group' : 'New bot'
  const createLabel = group ? 'Create group' : 'Create bot'
  const title = tr(existing ? editTitle : newTitle)

  function update(changes: Partial<Profile>) {
    return setProfile({ ...draft, ...changes })
  }

  const av = draft.avatar

  function change(value: Partial<typeof av>) {
    return update({
      avatar: {
        ...av,
        photo: undefined,
        ...value,
      },
    })
  }

  const bots = data.profiles.filter((profile) => profile.kind === 'bot')

  function close() {
    return finish ? finish() : patch({ editor: undefined })
  }

  async function saveProfile() {
    await call('profile', draft)
    await refresh()

    // Return the new bot to the group editor so the group draft stays open.
    if (finish) {
      return finish(draft)
    }

    close()

    if (!existing) {
      showProfile(draft.id)
    }
  }

  function list(
    k: 'servers' | 'skills',
    items: {
      id: string
      name: string
      enabled?: boolean
    }[],
  ) {
    return (
      <div className="flex max-h-40 flex-col gap-1 overflow-auto">
        {items.map((item) => (
          <label
            key={item.id}
            className="flex cursor-pointer items-center gap-2 rounded-lg p-1.5 text-sm hover:bg-muted"
          >
            <Checkbox
              checked={draft[k].includes(item.id)}
              onCheckedChange={(checked) => {
                const next = checked ? [...draft[k], item.id] : draft[k].filter((id) => id !== item.id)

                update({ [k]: next })
              }}
            />

            {item.name}
            {item.enabled === false && ' (' + tr('Disabled') + ')'}
          </label>
        ))}
      </div>
    )
  }

  return (
    <Modal title={title} close={close} initialFocus={nameInput} className="overflow-hidden">
      {child && (
        <ProfileForm
          initial={child}
          finish={(bot) => {
            setChild(undefined)

            if (bot) {
              update({
                members: [...draft.members, bot.id],
                lead: draft.lead || bot.id,
              })
            }
          }}
        />
      )}
      <FieldGroup className="-mx-2 min-h-0 gap-4 overflow-y-auto px-2 py-1">
        <div className="flex items-center gap-4">
          {group ? (
            <ProfileFace profile={draft} profiles={bots} size={62} />
          ) : (
            <button aria-label={tr('Customize avatar')} onClick={() => setCustom(!custom)}>
              <Face variant="preview" value={av} size={70} />
            </button>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Input
              ref={nameInput}
              aria-label={tr('Name')}
              placeholder={group ? tr('Group name') : tr('Bot name')}
              value={draft.name}
              onChange={(e) => update({ name: e.target.value })}
            />
            {!group && (
              <div className="flex items-center gap-1">
                <Button size="sm" variant="outline" onClick={() => setCustom(!custom)}>
                  {custom ? tr('Done') : tr('Edit avatar')}
                </Button>
                <Icon
                  label={tr('Random avatar')}
                  icon={Dices}
                  onClick={() => update({ avatar: randomAvatar() })}
                />
                <Icon
                  icon={ImagePlus}
                  label={tr('Upload photo')}
                  onClick={() =>
                    run(call('pick', 'photo'), ([photo]) => {
                      if (photo) {
                        change({ photo })
                      }
                    })
                  }
                />
              </div>
            )}
          </div>
        </div>
        {custom && (
          <div className="flex flex-col gap-3 rounded-xl border p-3">
            <div className="grid grid-cols-7">
              {SHAPES.map(({ id: shape }) => (
                <button
                  key={shape}
                  onClick={() => change({ shape })}
                  aria-label={avatarLabel(shape)}
                  title={avatarLabel(shape)}
                  aria-pressed={shape === av.shape}
                  className={cn(
                    'grid place-items-center rounded-lg p-1 hover:bg-muted',
                    shape === av.shape && 'bg-selected',
                  )}
                >
                  <Face
                    variant="preview"
                    value={{
                      ...av,
                      shape,
                      photo: undefined,
                    }}
                    size={38}
                  />
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {avatarColors.map((color) => (
                <button
                  key={color}
                  aria-label={color}
                  className={cn(
                    'size-4 rounded-full',
                    av.color === color && 'ring-1 ring-foreground ring-offset-1',
                  )}
                  style={{ background: color }}
                  onClick={() => change({ color })}
                />
              ))}
              <input
                type="color"
                aria-label={tr('Custom color')}
                className="size-6"
                value={av.color}
                onChange={(e) => change({ color: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select
                label={tr('Style')}
                value={av.flat ? 'flat' : 'plush'}
                onChange={(v) => change({ flat: v === 'flat' })}
                options={[
                  ['plush', tr('Plush')],
                  ['flat', tr('Flat')],
                ]}
              />
              <Select
                label={tr('Expression')}
                value={av.face}
                onChange={(face) => change({ face })}
                options={EXPRESSIONS.map(({ id }) => [id, avatarLabel(id)])}
              />
            </div>
          </div>
        )}
        {group ? (
          <>
            <BotPicker
              bots={bots}
              selected={draft.members}
              change={(members) =>
                update({
                  members,
                  lead: members.includes(draft.lead) ? draft.lead : (members[0] ?? ''),
                })
              }
              createBot={() => setChild(newProfile())}
            />
            {draft.members.length < 2 && (
              <p className="text-xs text-muted-foreground">
                {tr('Select at least two bots to start a group.')}
              </p>
            )}
            <div className="flex gap-3">
              <Row title={tr('Coordinator')}>
                <Select
                  label={tr('Coordinator')}
                  value={draft.lead}
                  onChange={(lead) => update({ lead })}
                  options={bots.filter((bot) => draft.members.includes(bot.id)).map((b) => [b.id, b.name])}
                />
              </Row>
              <Row title={tr('Routing')}>
                <Select
                  label={tr('Routing')}
                  value={draft.mode}
                  onChange={(mode) => update({ mode: mode as Profile['mode'] })}
                  options={['Coordinator', 'Auto', 'Manual'].map((x) => [x, tr(x)])}
                />
              </Row>
            </div>
          </>
        ) : (
          <Row title={tr('Description')}>
            <Input
              value={description(draft)}
              placeholder={tr('Role and expertise')}
              onChange={(e) => update({ description: e.target.value })}
            />
          </Row>
        )}
        <Row title={group ? tr('Group instructions') : tr('System prompt')}>
          <Textarea
            value={
              draft.id === 'main' &&
              draft.instructions ===
                'Help the user with everyday tasks, software projects and building their team.'
                ? tr(draft.instructions)
                : draft.instructions
            }
            placeholder={
              group ? tr('How should this team work together?') : tr('How should this bot work?')
            }
            onChange={(e) => update({ instructions: e.target.value })}
          />
        </Row>
        {!group && (
          <div className="grid grid-cols-[1fr_120px] gap-3">
            <Row title={tr('Model')}>
              <Select
                label={tr('Model')}
                value={draft.model}
                options={[['', tr('Default model')], ...modelOptions(data.connections)]}
                onChange={(model) => update({ model })}
              />
              {existing && draft.model !== initial.model && (
                <span className="text-xs text-muted-foreground">
                  {tr(
                    'Future requests send chat history, attachments and relevant memories to this model.',
                  )}
                </span>
              )}
            </Row>
            <Row title={tr('Thinking level')}>
              <Select
                label={tr('Thinking level')}
                value={draft.thinking}
                onChange={(v) => update({ thinking: v as Profile['thinking'] })}
                options={['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].map((v) => [v, tr(v)])}
              />
            </Row>
          </div>
        )}
        <Row title={tr('Working folder')}>
          <div className="flex min-w-0 items-center gap-1">
            <Button
              variant="outline"
              className="min-w-0 flex-1 justify-start"
              onClick={() =>
                run(call('pick', 'folder'), ([folder]) => {
                  if (folder) {
                    update({ folder })
                  }
                })
              }
            >
              <FolderOpen />
              <span className="truncate">{draft.folder || tr('Default workspace')}</span>
            </Button>
            {draft.folder && (
              <Icon icon={X} label={tr('Reset folder')} onClick={() => update({ folder: '' })} />
            )}
          </div>
        </Row>
        {!group && data.skills.length > 0 && <Row title={tr('Skills')}>{list('skills', data.skills)}</Row>}
        {!group && data.servers.length > 0 && (
          <Row title={tr('MCP servers')}>{list('servers', data.servers)}</Row>
        )}
      </FieldGroup>
      <div className="flex shrink-0 justify-end gap-2">
        <Button variant="outline" onClick={close}>
          {tr('Cancel')}
        </Button>
        <Async disabled={!draft.name.trim() || (group && draft.members.length < 2)} onClick={saveProfile}>
          {tr(existing ? 'Save changes' : createLabel)}
        </Async>
      </div>
    </Modal>
  )
}

export { create, BotPicker, ProfileForm }
