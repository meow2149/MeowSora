import { locale, setLanguage, tr } from '@shared/i18n'
import { create } from 'zustand'
import { toast } from 'sonner'
import type { Bridge, Event } from '@shared/ipc'
import type { Message, Profile, Snapshot, UpdateState } from '@shared/schema'

declare global {
  interface Window {
    meowsora: Bridge
  }
}

type Page =
  | 'General'
  | 'Account & model'
  | 'Extensions'
  | 'Memory'
  | 'Usage'
  | 'Shortcuts'
  | 'Data'
  | 'About'

type UI = {
  data?: Snapshot
  thread: string
  back: string[]
  forward: string[]
  messages: Message[]
  page?: Page
  editor?: Profile
  detail?: 'sessions' | 'files' | 'info'
  settingsQuery: string
  update?: UpdateState
  search: boolean
  sidebar: boolean
  creating: boolean
  filesKey: number
}

const api = window.meowsora
const call = api.call

function applyLanguage(preference: Snapshot['prefs']['language']) {
  setLanguage(preference, api.systemLanguage)
  document.documentElement.lang = locale
}

applyLanguage('system')

function chatTitle(title: string) {
  return title === 'New chat' ? tr(title) : title
}

function description(profile: Profile) {
  return profile.id === 'main' && profile.description === 'Personal assistant'
    ? tr(profile.description)
    : profile.description
}

function error(err: unknown) {
  return toast.error(tr(err instanceof Error ? err.message : String(err)))
}

function run<T, R = T>(work: Promise<T>, then?: (value: T) => R | PromiseLike<R>) {
  void work.then(then).catch(error)
}

const key = api.platform === 'darwin' ? '⌘' : 'Ctrl+'

const useApp = create<UI>(() => ({
  thread: localStorage.thread ?? '',
  messages: [],
  back: [],
  forward: [],
  sidebar: true,
  search: false,
  settingsQuery: '',
  creating: false,
  filesKey: 0,
}))

const patch = useApp.setState
const state = useApp.getState

// The app mounts its views only after the first snapshot has loaded.
function snapshot({ data }: UI) {
  if (!data) {
    throw Error('Application data is unavailable.')
  }

  return data
}

function room() {
  const current = state()
  const data = snapshot(current)
  const thread = data.threads.find((thread) => thread.id === current.thread)
  const owner = data.profiles.find((profile) => profile.id === thread?.owner)

  if (!thread || !owner) {
    throw Error('The selected chat is unavailable.')
  }

  return {
    data,
    thread,
    owner,
  }
}

let refreshTimer: number | undefined

async function refresh() {
  const data = await call('snapshot', null)

  applyLanguage(data.prefs.language)

  const current = state()
  const found = data.threads.find((thread) => thread.id === current.thread)
  const selected = found ?? data.threads.find((thread) => thread.owner === 'main')

  if (!selected) {
    throw Error('The selected chat is unavailable.')
  }

  function valid(id: string) {
    return data.threads.some((thread) => thread.id === id)
  }

  patch({
    data,
    thread: selected.id,
    back: current.back.filter(valid),
    forward: current.forward.filter(valid),
  })

  if (!found || !current.data) {
    await openChat(selected.id)
  }
}

function navigate(direction: 'back' | 'forward') {
  const current = state()
  const list = current[direction].slice()
  let id

  while (list.length && (!id || id === current.thread)) {
    id = list.pop()
  }

  if (!id || id === current.thread) {
    return
  }

  const opposite = direction === 'back' ? 'forward' : 'back'

  patch({
    [direction]: list,
    [opposite]: [...current[opposite], current.thread],
  })
  run(openChat(id, undefined, true))
}

let messageRequest = 0

async function openChat(id: string, anchor?: string, navigating = false) {
  const current = state()

  if (!current.data?.threads.some((thread) => thread.id === id)) {
    return
  }

  if (!navigating && current.thread !== id) {
    patch({
      back: [...current.back, current.thread].slice(-200),
      forward: [],
    })
  }

  localStorage.thread = id

  patch({
    thread: id,
    messages: [],
    page: undefined,
    detail: undefined,
    editor: undefined,
    search: false,
  })

  const request = ++messageRequest

  await call('active', id)

  if (request !== messageRequest) {
    return
  }

  const messages = await call('thread', id)

  // Switching away and back can leave two requests for the same chat in flight.
  // Only the newest response may replace the visible messages.
  if (request !== messageRequest || id !== state().thread) {
    return
  }

  // A live reply may advance while the engine loads the earlier turns.
  const updates = new Map(state().messages.map((message) => [message.id, message]))

  patch({
    messages: [...messages.filter((message) => !updates.has(message.id)), ...updates.values()].sort(
      (a, b) => a.time - b.time,
    ),
  })

  if (anchor) {
    // Wait for React and the scroller to lay out the new message list.
    requestAnimationFrame(() => requestAnimationFrame(() => revealMessage(id, anchor)))
  }

  if (state().data?.threads.find((thread) => thread.id === id)?.unread) {
    await call('read', id)
  }
}

function revealMessage(thread: string, anchor: string) {
  if (state().thread !== thread) {
    return
  }

  const row = document.getElementById('message-' + anchor)

  row?.scrollIntoView({ block: 'center' })

  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    row?.animate([{ backgroundColor: 'var(--selected)' }, { backgroundColor: 'transparent' }], {
      duration: 1400,
    })
  }
}

function showProfile(id: string) {
  const thread = snapshot(state()).threads.find((thread) => thread.owner === id)

  if (thread) {
    run(openChat(thread.id))
  }
}

function newChat() {
  return run(call('newThread', room().owner.id), async (id) => {
    await refresh()
    await openChat(id)
  })
}

function edit(editor: Profile) {
  return patch({ editor, page: undefined })
}

function page(page?: Page) {
  return patch({
    page,
    settingsQuery: '',
    editor: undefined,
    search: false,
  })
}

function onEvent(event: Event) {
  if (event.kind === 'change') {
    refreshTimer ??= window.setTimeout(() => {
      refreshTimer = undefined
      run(refresh())
    }, 60)
  } else if (event.kind === 'message' && event.message.thread === state().thread) {
    const message = event.message

    patch(({ messages }) => {
      const next = messages.slice()
      const index = next.findIndex((x) => x.id === message.id)

      if (index === -1) {
        next.push(message)
      } else {
        next[index] = message
      }

      if (index !== -1 && messages[index].time !== message.time) {
        next.sort((a, b) => a.time - b.time)
      }

      return {
        messages: next,
        filesKey:
          state().filesKey +
          Number(
            !!message.trace?.some(
              (t) =>
                t.state !== 'Running' &&
                messages[index]?.trace?.find((x) => x.id === t.id)?.state !== t.state,
            ),
          ),
      }
    })
  } else if (event.kind === 'update') {
    patch({ update: event.value })
  } else if (event.kind === 'alert') {
    toast.error(tr(event.text))
  }
}

function time(n: number) {
  return new Date(n).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function clock(n: number) {
  return new Date(n).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
}

export {
  api,
  call,
  chatTitle,
  description,
  error,
  run,
  key,
  useApp,
  patch,
  state,
  room,
  snapshot,
  refresh,
  navigate,
  openChat,
  showProfile,
  newChat,
  edit,
  page,
  onEvent,
  time,
  clock,
}
export type { Page }
