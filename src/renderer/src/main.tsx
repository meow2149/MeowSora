import {
  snapshot,
  chatTitle,
  api,
  call,
  navigate,
  newChat,
  onEvent,
  openChat,
  page,
  patch,
  refresh,
  run,
  showProfile,
  state,
  time,
  useApp,
} from './state'
import './index.css'
import { tr } from '@shared/i18n'
import { useShallow } from 'zustand/react/shallow'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { AnimatePresence, MotionConfig } from 'motion/react'
import { toast, Toaster } from 'sonner'
import { History, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Event as AppEvent } from '@shared/ipc'
import type { Message } from '@shared/schema'
import { Modal } from './controls'
import { ProfileFace } from './face'
import { ProfileForm, create } from './profiles'
import { Chat } from './chats'
import { Preferences } from './settings'
import { ToolRail, Sidebar, railWidth, edge, minChatWidth } from './sidebar'
import { Detail } from './chat-details'

function excerpt(body: string, query: string) {
  const text = body
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|\x60+|^#+\s)/gm, '')
    .replace(/\s+/g, ' ')

  const index = text.toLowerCase().indexOf(query.trim().toLowerCase())
  const start = Math.max(0, index - 32)

  return (start ? '…' : '') + text.slice(start, start + 140)
}

function SearchAll() {
  const [text, setText] = useState('')
  const [hits, setHits] = useState<Message[]>([])

  const data = useApp(snapshot)

  useEffect(() => {
    // Clearing the timer cannot cancel an in-flight search. Discard results for an older query.
    let active = true

    const timer = setTimeout(
      () =>
        run(call('search', text), (m) => {
          if (active) {
            setHits(m)
          }
        }),
      150,
    )

    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [text])

  return (
    <Modal title={tr('Search')} close={() => patch({ search: false })}>
      <Input
        placeholder={tr('Search bots, groups and messages')}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex max-h-96 flex-col gap-1 overflow-auto">
        {data.profiles
          .filter((profile) => profile.name.toLowerCase().includes(text.toLowerCase()))
          .map((p) => (
            <button
              key={p.id}
              className="flex items-center gap-2 rounded-md p-1 hover:bg-muted hover:[--face-edge:var(--muted)]"
              onClick={() => showProfile(p.id)}
            >
              <ProfileFace profile={p} profiles={data.profiles} size={32} />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        {hits.map((m) => {
          const t = data.threads.find((thread) => thread.id === m.thread)
          const p = data.profiles.find((profile) => profile.id === t?.owner)

          return (
            <button
              key={m.id}
              className="flex items-center gap-2 rounded-md p-2 text-left hover:bg-muted"
              onClick={() => run(openChat(m.thread, m.id))}
            >
              <History className="size-4 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="flex-1 truncate">
                    {p?.name} · {t && chatTitle(t.title)}
                  </span>
                  {time(m.time)}
                </span>
                <span className="truncate">
                  {m.bot ? m.name : tr('You')} — {excerpt(m.text, text)}
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </Modal>
  )
}

function UpdateNotice() {
  const update = useApp((s) => s.update)

  useEffect(() => {
    if (update?.status !== 'ready') {
      return
    }

    const id = toast(tr('MeowSora {version} is ready', { version: update.version }), {
      description: tr('Restart now or install the update when you quit.'),
      duration: Infinity,
      action: {
        label: tr('Restart now'),
        onClick: () => run(call('update', 'install')),
      },
      cancel: {
        label: tr('Later'),
        onClick: () => toast.dismiss(id),
      },
    })

    return () => {
      toast.dismiss(id)
    }
  }, [update])

  return null
}

function handleAppEvent(event: AppEvent) {
  if (event.kind !== 'shortcut' || !state().data) {
    return onEvent(event)
  }

  switch (event.key) {
    case 'back':
    case 'forward':
      if (document.querySelector('[role="dialog"]')) {
        return
      }

      if (!state().page) {
        navigate(event.key)
      } else if (event.key === 'back') {
        page()
      }
      break
    case 'settings':
      page('General')
      break
    case 'search':
      patch({ search: true })
      break
    case 'sidebar':
      if (!state().page) {
        patch({ sidebar: !state().sidebar })
      }
      break
    case 'chat':
      newChat()
      break
    case 'bot':
    case 'group':
      create(event.key)
      break
  }
}

function App() {
  const {
    data,
    thread,
    sidebar,
    page: current,
    editor,
    search,
    detail,
  } = useApp(
    useShallow(({ data, thread, sidebar, page, editor, search, detail }) => ({
      data,
      thread,
      sidebar,
      page,
      editor,
      search,
      detail,
    })),
  )

  const [loadError, setLoadError] = useState('')
  const [viewport, setViewport] = useState(window.innerWidth)
  const [preferredWidth, setPreferredWidth] = useState(Number(localStorage.sidebarWidth) || 254)

  const width = Math.min(
    Math.max(218, preferredWidth),
    370,
    Math.max(218, viewport - railWidth - edge - minChatWidth),
  )

  const overlay = viewport - edge - railWidth - (sidebar ? width : 0) < 750

  useEffect(() => {
    function update() {
      return setViewport(window.innerWidth)
    }

    function close(event: KeyboardEvent) {
      if (
        event.key === 'Escape' &&
        !event.isComposing &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]:not([hidden] *)',
        )
      ) {
        if (state().page) {
          page()
        } else {
          patch({ detail: undefined })
        }
      }
    }

    window.addEventListener('resize', update)
    window.addEventListener('keydown', close)

    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('keydown', close)
    }
  }, [])

  useEffect(() => {
    const off = api.listen(handleAppEvent)

    run(call('update', 'status'), (update) => {
      if (!state().update) {
        patch({ update })
      }
    })

    void refresh().catch((e) => setLoadError(e.message))

    return off
  }, [])

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')

    function sync() {
      return document.documentElement.classList.toggle(
        'dark',
        data?.prefs.theme === 'dark' || (data?.prefs.theme !== 'light' && media.matches),
      )
    }

    sync()
    media.addEventListener('change', sync)

    return () => media.removeEventListener('change', sync)
  }, [data?.prefs.theme])

  if (loadError) {
    return (
      <div className="grid h-screen place-content-center gap-3">
        {tr(loadError)}
        <Button onClick={() => location.reload()}>{tr('Reload')}</Button>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="grid h-screen place-content-center">
        <LoaderCircle className="animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delay={400}>
        <UpdateNotice />
        <div className="flex h-dvh w-screen bg-chrome" style={{ paddingRight: edge, paddingBottom: edge }}>
          <ToolRail />
          <div className="flex min-w-0 flex-1" hidden={!!current}>
            <AnimatePresence initial={false}>
              {sidebar && <Sidebar width={width} resize={setPreferredWidth} />}
            </AnimatePresence>
            <Chat key={thread} docked={!!detail && !overlay} />
            {overlay && detail && (
              <button
                aria-label={tr('Dismiss panel')}
                className="absolute inset-0 bg-foreground/10"
                onClick={() => patch({ detail: undefined })}
              />
            )}
            <AnimatePresence mode="wait">
              {detail && <Detail key={detail + thread} overlay={overlay} />}
            </AnimatePresence>
          </div>
          {current && <Preferences tab={current} width={width} />}
          {search && <SearchAll />}
          {editor && <ProfileForm initial={editor} />}
        </div>
        {createPortal(
          <Toaster
            position="bottom-right"
            theme={data.prefs.theme}
            closeButton
            containerAriaLabel={tr('Notifications')}
            toastOptions={{ closeButtonAriaLabel: tr('Close toast') }}
          />,
          document.body,
        )}
      </TooltipProvider>
    </MotionConfig>
  )
}

const container = document.getElementById('root')

if (!container) {
  throw Error('Missing application root element.')
}

createRoot(container).render(<App />)
