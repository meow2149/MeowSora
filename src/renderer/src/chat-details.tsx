import { tr } from '@shared/i18n'
import type { Result } from '@shared/ipc'
import { groupMembers } from '@shared/routing'
import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { cn } from 'cn'
import {
  ChevronRight,
  Ellipsis,
  Plus,
  Trash2,
  X,
  RefreshCw,
  FolderOpen,
  File,
  ChevronLeft,
  Check,
  SquarePen,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon, Modal, Menu, Async, titleBar } from './controls'
import {
  description,
  chatTitle,
  call,
  edit,
  newChat,
  openChat,
  patch,
  room,
  run,
  showProfile,
  time,
  useApp,
} from './state'
import { Face, ProfileFace } from './face'
import { Code } from './chat-output'
import { Tasks } from './tasks'

const panelTitles = {
  files: 'Project files',
  sessions: 'Chat history',
  info: 'Details',
}

function Detail({ overlay }: { overlay: boolean }) {
  const { owner, data, thread } = room()
  const detail = useApp((s) => s.detail)
  const fileVersion = useApp((s) => s.filesKey)

  const [query, setQuery] = useState('')
  const [renamingId, setRenamingId] = useState('')
  const [name, setName] = useState('')

  const [files, setFiles] = useState<Result<'files'>>([])
  const [directory, setDirectory] = useState('')
  const [version, setVersion] = useState(0)
  const [fileError, setFileError] = useState('')

  const [view, setView] = useState('')
  const [path, setPath] = useState('')

  useEffect(() => {
    if (detail !== 'files') {
      return
    }

    // Focus and polling can trigger the same read. Ignore results after the user changes folders.
    let alive = true
    let loading = false

    async function readDirectory() {
      if (loading || document.hidden) {
        return
      }

      loading = true

      try {
        const rows = await call('files', { id: owner.id, dir: directory })

        if (alive) {
          setFiles((previous) =>
            previous.length === rows.length &&
            previous.every((v, i) => v.path === rows[i].path && v.dir === rows[i].dir)
              ? previous
              : rows,
          )

          setFileError('')
        }
      } catch {
        if (alive) {
          setFiles([])
          setFileError(tr('Folder unavailable. Check the path or choose another folder.'))
        }
      } finally {
        loading = false
      }
    }

    function refreshDirectory() {
      void readDirectory()
    }

    refreshDirectory()

    const timer = setInterval(refreshDirectory, 2500)

    window.addEventListener('focus', refreshDirectory)

    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener('focus', refreshDirectory)
    }
  }, [directory, detail, owner.id, owner.folder, version, fileVersion])

  const used = useApp((s) => s.messages.findLast((message) => message.bot)?.memories)

  const people = groupMembers(owner, data.profiles)

  return (
    <motion.aside
      initial={{ width: 0 }}
      animate={{ width: 290 }}
      exit={{ width: 0 }}
      transition={{ duration: 0.18 }}
      className={cn(
        'flex shrink-0 flex-col overflow-hidden bg-chrome',
        overlay && 'absolute top-0 right-1 bottom-1 rounded-br-[14px] shadow-xl',
      )}
    >
      <div className={cn(titleBar, 'w-[290px] justify-between px-4 font-semibold')}>
        {tr(panelTitles[detail ?? 'info'])}
        <Icon
          size="icon-sm"
          icon={X}
          label={tr('Close panel')}
          onClick={() => patch({ detail: undefined })}
        />
      </div>
      <div className="flex w-[290px] flex-1 flex-col gap-2 overflow-y-auto rounded-r-[14px] border-l border-pane-divider bg-workspace p-3 [--face-edge:var(--workspace)]">
        {detail === 'info' && (
          <>
            <div className="flex flex-col items-center gap-2 p-4">
              <ProfileFace profile={owner} profiles={data.profiles} size={88} />
              <h2 className="max-w-full truncate font-semibold">{owner.name}</h2>
              <span className="text-xs text-muted-foreground">
                {owner.kind === 'bot' ? description(owner) : tr(owner.mode)}
              </span>
            </div>
            <Button variant="outline" onClick={() => edit(owner)}>
              {tr(owner.kind === 'bot' ? 'Edit bot' : 'Edit group')}
            </Button>
            <Button variant="outline" onClick={() => patch({ detail: 'files' })}>
              <FolderOpen />
              {tr('Project files')}
            </Button>
            {people.length > 0 && (
              <div
                className="flex max-h-[40vh] shrink-0 flex-col gap-0.5 overflow-y-auto"
                aria-label={tr('Group members')}
                role="group"
              >
                {people.map((b) => (
                  <button
                    key={b.id}
                    className="flex shrink-0 items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent"
                    onClick={() => showProfile(b.id)}
                  >
                    <Face value={b.avatar} size={28} />
                    <span className="truncate">{b.name}</span>
                    {owner.lead === b.id && (
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                        {tr('Coordinator')}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {!!used?.length && (
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer text-muted-foreground">
                  {tr('Memories used in last reply')}
                </summary>
                {used.map((id) => {
                  const memory = data.memories.find((memory) => memory.id === id)

                  return (
                    <p key={id} className="mt-2 wrap-anywhere">
                      {memory ? tr(memory.scope) + ' · ' + memory.text : tr('Memory removed')}
                    </p>
                  )
                })}
              </details>
            )}
            <Tasks thread={thread.id} />
            <p className="mt-4 text-xs leading-5 text-muted-foreground">
              {tr(
                'Full access. Bots can modify files and run commands as your system user. Your messages and relevant data are shared with the selected model and tools.',
              )}
            </p>
          </>
        )}
        {detail === 'sessions' && (
          <>
            <Button variant="outline" onClick={newChat}>
              <Plus />
              {tr('New chat')}
            </Button>
            <Input
              placeholder={tr('Search chats')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {data.threads
              .filter(
                (thread) =>
                  thread.owner === owner.id &&
                  chatTitle(thread.title).toLowerCase().includes(query.toLowerCase()),
              )
              .map((t) => (
                <div
                  key={t.id}
                  className={cn(
                    'flex items-center gap-1 rounded-lg p-2 hover:bg-accent',
                    t.id === thread.id && 'bg-selected',
                  )}
                >
                  {renamingId === t.id ? (
                    <>
                      <Input value={name} onChange={(e) => setName(e.target.value)} />
                      <Icon
                        icon={Check}
                        label={tr('Save name')}
                        onClick={() =>
                          run(call('rename', { id: t.id, title: name }), () => setRenamingId(''))
                        }
                      />
                    </>
                  ) : (
                    <>
                      <button
                        className="min-w-0 flex-1 truncate text-left"
                        onClick={() => run(openChat(t.id))}
                      >
                        {chatTitle(t.title)}
                        <div className="text-xs text-muted-foreground">{time(t.time)}</div>
                      </button>
                      <Menu
                        items={[
                          {
                            label: tr('Rename'),
                            icon: SquarePen,
                            action: () => {
                              setRenamingId(t.id)
                              setName(t.title)
                            },
                          },
                          {
                            label: tr('Delete'),
                            icon: Trash2,
                            danger: true,
                            action: () => {
                              if (confirm(tr('Delete this chat?'))) {
                                run(call('deleteThread', t.id))
                              }
                            },
                          },
                        ]}
                      >
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={tr('{title} chat options', { title: chatTitle(t.title) })}
                        >
                          <Ellipsis className="size-3.5" />
                        </Button>
                      </Menu>
                    </>
                  )}
                </div>
              ))}
          </>
        )}
        {detail === 'files' && (
          <>
            <button
              className="flex items-center gap-2 text-left text-xs break-all text-muted-foreground hover:underline"
              onClick={() =>
                run(
                  call('open', {
                    target: owner.folder || data.workspace,
                    action: 'file',
                  }),
                )
              }
            >
              <FolderOpen className="size-4 shrink-0" />
              {owner.folder || data.workspace}
            </button>
            <Button
              variant="outline"
              onClick={() =>
                run(call('git', owner.id), (v) => {
                  setView(v === 'This folder is not a Git repository.' ? tr(v) : v)
                  setPath('Git changes')
                })
              }
            >
              {tr('Git changes')}
            </Button>
            <div className="flex items-center gap-1">
              <Input
                placeholder={tr('Filter files')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Icon label={tr('Refresh files')} icon={RefreshCw} onClick={() => setVersion((v) => v + 1)} />
            </div>
            {fileError && <p className="text-xs text-muted-foreground">{fileError}</p>}
            {directory && (
              <button
                className="flex items-center gap-1 text-left"
                onClick={() => setDirectory(directory.split(/[\\/]/).slice(0, -1).join('/'))}
              >
                <ChevronLeft className="size-4" />
                {tr('Back')}
              </button>
            )}
            {files
              .filter((f) => f.name.toLowerCase().includes(query.toLowerCase()))
              .map((f) => (
                <button
                  className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] hover:bg-accent"
                  key={f.path}
                  onClick={() =>
                    f.dir
                      ? setDirectory(f.path)
                      : run(call('preview', { id: owner.id, path: f.path }), (v) => {
                          setView(v)
                          setPath(f.path)
                        })
                  }
                >
                  {f.dir ? <FolderOpen className="size-4" /> : <File className="size-4" />}
                  <span className="flex-1 truncate">{f.name}</span>
                  {f.dir && <ChevronRight className="size-3" />}
                </button>
              ))}
            {path && (
              <Modal
                title={path === 'Git changes' ? tr('Git changes') : path}
                close={() => setPath('')}
                className="sm:max-w-3xl"
              >
                <Code
                  value={view}
                  lang={path === 'Git changes' ? 'diff' : (path.split('.').at(-1) ?? 'text')}
                />
                {path !== 'Git changes' && (
                  <Async
                    variant="outline"
                    onClick={() =>
                      call('open', {
                        target: (owner.folder || data.workspace) + '/' + path,
                        action: 'file',
                      })
                    }
                  >
                    {tr('Open externally')}
                  </Async>
                )}
              </Modal>
            )}
          </>
        )}
      </div>
    </motion.aside>
  )
}

export { Detail }
