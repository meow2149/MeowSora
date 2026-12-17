import { snapshot, api, call, page, patch, run, useApp, key } from './state'
import { tr } from '@shared/i18n'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Archive,
  ChartNoAxesColumn,
  Search,
  Info,
  Keyboard,
  CircleUserRound,
  Settings2,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from 'cn'
import type { Prefs } from '@shared/schema'
import type { Result } from '@shared/ipc'
import { Field, FieldTitle } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Kbd } from '@/components/ui/kbd'
import { Async, Modal, Select, titleBar } from './controls'
import { Account } from './account-settings'
import type { Page } from './state'
import logo from '../../../resources/branding/logo.svg'
import { Extensions } from './extension-settings'
import { Memories } from './memory-settings'
import { Meter } from './usage-settings'

const tabs = [
  ['General', Settings2],
  ['Account & model', CircleUserRound],
  ['Usage', ChartNoAxesColumn],
  ['Shortcuts', Keyboard],
  ['Data', Archive],
  ['About', Info],
] as const

function PreferenceRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Field orientation="horizontal" className="justify-between gap-3 border-b pb-4">
      <FieldTitle className="font-normal">{title}</FieldTitle>
      <div className="w-48">{children}</div>
    </Field>
  )
}

function AppUpdate() {
  const update = useApp((s) => s.update)

  if (update?.status === 'disabled') {
    return (
      <p className="text-sm text-muted-foreground">
        {tr('Update checks are available in release builds.')}
      </p>
    )
  }

  if (update?.status === 'ready') {
    return (
      <Button onClick={() => run(call('update', 'install'))}>
        {tr('Restart and install {version}', { version: update.version })}
      </Button>
    )
  }

  if (update?.status === 'downloading') {
    return (
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        <label htmlFor="update-progress">{tr('Downloading {version} ({percent}%)', update)}</label>
        <progress
          id="update-progress"
          className="h-1.5 w-full accent-primary"
          max={100}
          value={update.percent}
        />
      </div>
    )
  }

  const checking = update?.status === 'checking'
  const failed = update?.status === 'failed'
  const checkLabel = failed ? 'Retry' : 'Check for updates'

  return (
    <>
      <Button variant="outline" disabled={!update || checking} onClick={() => run(call('update', 'check'))}>
        {tr(checking ? 'Checking for updates…' : checkLabel)}
      </Button>
      <span role="status" className="text-sm text-muted-foreground">
        {failed && tr('Could not check or download updates. Please try again.')}
        {update?.status === 'current' && tr('You are up to date')}
      </span>
    </>
  )
}

function General() {
  const prefs = useApp((s) => snapshot(s).prefs)

  function update(v: Partial<Prefs>) {
    return run(call('settings', { ...prefs, ...v }))
  }

  return (
    <>
      <PreferenceRow title={tr('Language')}>
        <Select
          label={tr('Language')}
          value={prefs.language}
          options={[
            ['system', tr('Follow system')],
            ['en', 'English'],
            ['zh-CN', '简体中文'],
          ]}
          onChange={(language) => update({ language: language as Prefs['language'] })}
        />
      </PreferenceRow>
      <PreferenceRow title={tr('Appearance')}>
        <Select
          value={prefs.theme}
          label={tr('Appearance')}
          options={['System', 'Light', 'Dark'].map((t) => [t.toLowerCase(), tr(t)])}
          onChange={(v) => update({ theme: v as Prefs['theme'] })}
        />
      </PreferenceRow>
      {(
        [
          ['notify', 'Reply notifications'],
          ['background', 'Keep running when the window closes'],
          ['launch', 'Open at login'],
          ['updates', 'Check for updates automatically'],
        ] as const
      ).map(([k, label]) => (
        <label key={k} className="flex items-center justify-between gap-3 border-b pb-4">
          {tr(label)}
          <Switch checked={prefs[k]} onCheckedChange={(v) => update({ [k]: v })} />
        </label>
      ))}
    </>
  )
}

function DataTransfer() {
  const [preview, setPreview] = useState<Result<'import'>>(null)

  return (
    <>
      <p className="leading-6 text-muted-foreground">
        {tr(
          'Transfer contacts, chat text and the current ChatGPT workspace’s memories as JSON. Attachments, tool history, usage, sign-in details and extensions stay on this device.',
        )}
      </p>
      <Async
        variant="outline"
        onClick={async () => {
          const message = await call('export', null)

          if (message) {
            toast.success(tr(message))
          }
        }}
      >
        {tr('Export chat data')}
      </Async>
      <Async variant="outline" onClick={async () => setPreview(await call('import', null))}>
        {tr('Import chat data')}
      </Async>
      {preview && (
        <Modal title={tr('Review import')} close={() => setPreview(null)}>
          <p className="text-sm text-muted-foreground">
            {tr(
              'Existing records are kept. Only import files you trust. Contacts can include instructions and local folder paths.',
            )}
          </p>
          {preview.counts.map((row) => (
            <div className="flex justify-between text-sm" key={row.label}>
              <span className="capitalize">{tr(row.label)}</span>
              <span>{tr('{add} new · {skip} skipped', { add: row.add, skip: row.skip })}</span>
            </div>
          ))}
          <Async
            disabled={!preview.counts.some((c) => c.add)}
            onClick={async () => {
              const message = await call('confirmImport', preview.id)

              setPreview(null)
              toast.success(tr(message))
            }}
          >
            {tr('Import selected file')}
          </Async>
        </Modal>
      )}
    </>
  )
}

function Shortcuts() {
  return (
    <>
      {[
        [key + 'N', 'New chat'],
        [api.platform === 'darwin' ? '⌘[ / ⌘]' : 'Alt+← / Alt+→', 'Previous / next chat'],
        [key + 'Shift+B', 'New bot'],
        [key + 'Shift+N', 'New group'],
        [key + 'K', 'Search'],
        [key + '\\', 'Toggle sidebar'],
        ['Enter', 'Send'],
        ['Shift+Enter', 'New line'],
      ].map(([k, v]) => (
        <div key={k} className="flex justify-between border-b pb-3">
          {tr(v)}
          <Kbd>{k}</Kbd>
        </div>
      ))}
    </>
  )
}

function About() {
  const version = useApp((s) => snapshot(s).codex.version)

  return (
    <div className="flex flex-col items-center gap-3 pt-16">
      <img className="size-20" src={logo} alt="" />
      <b className="text-lg">MeowSora</b>
      <span className="text-sm text-muted-foreground">
        {tr('Version')} {api.version}
      </span>
      {version && (
        <span className="text-sm text-muted-foreground">{tr('Codex engine {version}', { version })}</span>
      )}
      <AppUpdate />
    </div>
  )
}

const sectionsByPage = {
  General,
  'Account & model': Account,
  Extensions,
  Memory: Memories,
  Usage: Meter,
  Data: DataTransfer,
  Shortcuts,
  About,
}

function Preferences({ tab, width }: { tab: Page; width: number }) {
  const Section = sectionsByPage[tab]

  const query = useApp((s) => s.settingsQuery)

  const heading = useRef<HTMLHeadingElement>(null)
  const filter = query.trim().toLowerCase()
  const sections = tabs.filter(([name]) => [name, tr(name)].some((s) => s.toLowerCase().includes(filter)))

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [tab])

  if (tab === 'Memory' || tab === 'Extensions') {
    return (
      <main aria-labelledby="page-heading" className="flex min-w-0 flex-1 flex-col">
        <div aria-hidden className={titleBar} />
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto rounded-[14px] bg-workspace px-[max(1.5rem,calc((100%_-_912px)/2))] pt-5 pb-6 text-sm [--face-edge:var(--workspace)]">
          <h1
            id="page-heading"
            ref={heading}
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight outline-none"
          >
            {tr(tab)}
          </h1>
          <Section />
        </div>
      </main>
    )
  }

  return (
    <main
      aria-label={tr('Settings')}
      className="grid min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)]"
      style={{ gridTemplateColumns: 'min(' + width + 'px, 32%) minmax(0,1fr)' }}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          query &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault()
          patch({ settingsQuery: '' })
        }
      }}
    >
      <div aria-hidden className={cn(titleBar, 'col-span-full')} />
      <nav
        aria-label={tr('Settings')}
        className="flex min-h-0 flex-col gap-3 rounded-l-[14px] border-r border-pane-divider bg-workspace px-2 pt-5"
      >
        <h1 ref={heading} tabIndex={-1} className="px-2 text-xl font-semibold tracking-tight outline-none">
          {tr('Settings')}
        </h1>
        <InputGroup className="h-8 shrink-0 rounded-full border-transparent bg-surface dark:bg-surface">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={tr('Search sections')}
            placeholder={tr('Search sections')}
            value={query}
            onChange={(e) => patch({ settingsQuery: e.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && sections.length) {
                page(sections[0][0])
              }
            }}
          />
        </InputGroup>
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pb-3">
          {sections.map(([name, I]) => (
            <button
              key={name}
              aria-current={name === tab ? 'page' : undefined}
              className="flex h-9 shrink-0 items-center gap-3 rounded-lg px-3 text-sm hover:bg-accent aria-[current=page]:bg-selected aria-[current=page]:font-medium focus-visible:-outline-offset-2"
              onClick={() => page(name)}
            >
              <I className="size-4" />
              {tr(name)}
            </button>
          ))}
          {!sections.length && (
            <p className="px-2 py-3 text-sm text-muted-foreground">{tr('No matching sections')}</p>
          )}
        </div>
      </nav>
      <section
        aria-labelledby="settings-section"
        key={tab}
        className="flex min-h-0 min-w-0 flex-col gap-5 overflow-y-auto rounded-r-[14px] bg-workspace px-[max(1.5rem,calc((100%_-_912px)/2))] pt-5 pb-6 text-sm [--face-edge:var(--workspace)]"
      >
        <h2 id="settings-section" className="shrink-0 text-xl font-semibold tracking-tight">
          {tr(tab)}
        </h2>
        <Section />
      </section>
    </main>
  )
}

export { Preferences }
