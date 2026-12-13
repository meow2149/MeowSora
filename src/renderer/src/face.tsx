import { tr } from '@shared/i18n'
import { useEffect, useRef, memo, useId } from 'react'
import { cn } from 'cn'
import { render, createComponent } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { BloubBot } from '@norbert_bodziony/bloub'
import type { ExpressionId } from '@norbert_bodziony/bloub'
import { PlushBot } from '@norbert_bodziony/bloub/plush'
import type { PlushShapeId, PlushState } from '@norbert_bodziony/bloub/plush'
import { UsersRound } from 'lucide-react'
import type { Avatar, Profile } from '@shared/schema'

type Props = {
  value: Avatar
  size?: number
  mood?: string
  working?: boolean
  variant?: 'default' | 'cluster' | 'message'
  phase?: number
}

type AnimationOptions = Pick<Avatar, 'color' | 'shape' | 'face' | 'flat'> & {
  phase: number
  eyeScale: number
}

const shapes = {
  galet: 'Pebble',
  cercle: 'Circle',
  squircle: 'Squircle',
  capsule: 'Capsule',
  triangle: 'Triangle',
  hexagone: 'Hexagon',
  nuage: 'Cloud',
  carre: 'Square',
  losange: 'Diamond',
  pentagone: 'Pentagon',
  fantome: 'Ghost',
  meduse: 'Jellyfish',
  poulpe: 'Octopus',
}

const faces = {
  neutre: 'Calm',
  attentif: 'Attentive',
  surpris: 'Surprised',
  excite: 'Excited',
  heureux: 'Happy',
  hilare: 'Laughing',
  colere: 'Angry',
  triste: 'Sad',
  effraye: 'Scared',
  mefiant: 'Wary',
  confus: 'Confused',
  curieux: 'Curious',
  fier: 'Proud',
  timide: 'Shy',
  blase: 'Unimpressed',
  somnolent: 'Sleepy',
}

const colors = [
  '#f35151',
  '#f78d36',
  '#f4bc22',
  '#91cd30',
  '#24bd68',
  '#14b6b0',
  '#36a5f2',
  '#4385fe',
  '#5766ec',
  '#9857ed',
  '#ed5abb',
  '#f27ba5',
  '#34479c',
  '#8f324e',
  '#8b5e3c',
  '#d6b98c',
  '#8b939f',
]

function randomAvatar(): Avatar {
  function one(a: string[]) {
    return a[Math.floor(Math.random() * a.length)]
  }

  return {
    color: one(colors),
    shape: one(Object.keys(shapes)),
    face: one(['heureux', 'neutre', 'curieux', 'attentif', 'fier']),
    flat: false,
  }
}

const expressions: Record<string, ExpressionId> = {
  read: 'attentif',
  edit: 'fier',
  write: 'fier',
  bash: 'excite',
  powershell: 'excite',
  delegate: 'curieux',
  Failed: 'triste',
  Completed: 'heureux',
  Waiting: 'curieux',
  grep: 'curieux',
  find: 'curieux',
  review: 'attentif',
  Writing: 'attentif',
  Connecting: 'attentif',
  Thinking: 'attentif',
  Running: 'attentif',
}

function isThinking(mood?: string) {
  return mood === 'Thinking' || mood === 'Connecting' || mood === 'Running'
}

// Keep one row of dots outside the animated SVG and any group outline filters.
function ThinkingDots({ size, color, className }: { size: number; color?: string; className?: string }) {
  return (
    <span
      data-slot="thinking-dots"
      aria-hidden
      className={cn(
        'pointer-events-none absolute top-0 left-1/2 z-10 flex -translate-x-1/2 gap-0.5 text-muted-foreground',
        className,
      )}
      style={{ color }}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={cn(
            'rounded-full bg-current motion-safe:animate-[thinking-dot_1.2s_ease-in-out_infinite]',
            size < 40 ? 'size-[3px]' : 'size-1',
          )}
          style={{ animationDelay: `${i * 150 - 1200}ms` }}
        />
      ))}
    </span>
  )
}

function observeAvatar(element: HTMLSpanElement) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const [paused, setPaused] = createSignal(reduced.matches)
  const [hover, setHover] = createSignal(false)
  let visible = true

  function syncPause() {
    setPaused(reduced.matches || document.hidden || !visible)
  }

  function enter() {
    setHover(true)
  }

  function leave() {
    setHover(false)
  }

  const observer = new IntersectionObserver(([item]) => {
    visible = item.isIntersecting
    syncPause()
  })

  observer.observe(element)
  reduced.addEventListener('change', syncPause)
  document.addEventListener('visibilitychange', syncPause)
  element.addEventListener('pointerenter', enter)
  element.addEventListener('pointerleave', leave)

  function disconnect() {
    observer.disconnect()
    reduced.removeEventListener('change', syncPause)
    document.removeEventListener('visibilitychange', syncPause)
    element.removeEventListener('pointerenter', enter)
    element.removeEventListener('pointerleave', leave)
  }

  return {
    paused,
    hover,
    disconnect,
  }
}

function plushState(mood: string, wink: boolean): PlushState {
  if (wink) {
    return 'wink'
  }

  switch (mood) {
    case 'Failed':
      return 'failed'
    case 'Waiting':
      return 'notify'
    case 'Asleep':
      return 'asleep'
    default:
      return 'idle'
  }
}

function mountAvatar(element: HTMLSpanElement, options: AnimationOptions) {
  const [mood, setMood] = createSignal('Idle')
  const { paused, hover, disconnect } = observeAvatar(element)

  const common = {
    size: 100,
    initialPhase: options.phase,
    shape: options.shape as PlushShapeId,
    color: options.color,
    autoPause: true,
    fps: 30,
  }

  function expression() {
    return expressions[mood()] ?? (options.face as ExpressionId)
  }

  // Spreading a getter reads it once. Keep live Solid signals on the final props object.
  function renderAvatar() {
    if (options.flat) {
      return createComponent(BloubBot, {
        ...common,

        get expression() {
          return expression()
        },

        get paused() {
          return paused()
        },

        get state() {
          if (hover()) {
            return 'wink'
          }

          return mood() === 'Connecting' ? 'swirl' : 'idle'
        },
      })
    }

    return createComponent(PlushBot, {
      ...common,
      eyeScale: options.eyeScale,

      get expression() {
        return expression()
      },

      get paused() {
        return paused()
      },

      get state() {
        return plushState(mood(), hover() && !paused())
      },
    })
  }

  const unmount = render(renderAvatar, element)

  function dispose() {
    disconnect()
    unmount()
  }

  return { setMood, dispose }
}

const Face = memo(function Face({
  value,
  size = 38,
  mood = 'Idle',
  working = isThinking(mood),
  variant = 'default',
  phase = 0,
}: Props) {
  const { color, shape, face, flat, photo } = value
  const cluster = variant === 'cluster'

  const host = useRef<HTMLSpanElement>(null)
  const animation = useRef<ReturnType<typeof mountAvatar> | null>(null)

  useEffect(() => {
    const element = host.current

    if (!element || photo) {
      return
    }

    const instance = mountAvatar(element, {
      color,
      shape,
      face,
      flat,
      phase,
      eyeScale: !cluster && size < 50 ? 1.18 : 1,
    })

    animation.current = instance

    return () => {
      animation.current = null
      instance.dispose()
    }
  }, [cluster, phase, size, color, shape, photo, face, flat])

  // Update the existing animation on mood changes and reapply the mood after a remount.
  useEffect(() => {
    animation.current?.setMood(mood)
  }, [mood, cluster, phase, size, color, shape, photo, face, flat])

  return (
    <span
      aria-hidden
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {photo ? (
        <img className="size-full rounded-full object-cover" src={photo} alt="" />
      ) : (
        <span
          ref={host}
          className={cn(
            'inline-grid size-full place-items-center [&>svg]:overflow-visible',
            variant === 'default' && 'scale-110 [&>svg]:size-full',
            variant === 'message' && '[&>svg]:size-full [&>svg]:scale-155',
            cluster && '[&>svg]:size-[128%] [&>svg]:-translate-y-[11%]',
            cluster && !flat && '[&>svg]:scale-[1.15]',
          )}
        />
      )}
      {!cluster && working && (
        <ThinkingDots
          size={size}
          color={color}
          className={cn(
            photo && '-top-1.5',
            !photo && size < 40 && '-top-0.5',
            variant === 'message' && 'top-full mt-1',
          )}
        />
      )}
    </span>
  )
})

function ProfileFace({
  profile,
  profiles,
  size = 38,
  mood,
}: {
  profile: Profile
  profiles: Profile[]
  size?: number
  mood?: string
}) {
  const ring = 'face-outline-' + useId()

  if (profile.kind === 'bot') {
    return <Face value={profile.avatar} size={size} mood={mood} />
  }

  const count = profile.members.length
  const visibleWithCounter = count < 13 ? 3 : 2
  const shown = count <= 4 ? count : visibleWithCounter
  const extra = count - shown
  const cells = shown + Number(extra > 0)

  const pitch = size * 0.38
  const outline = Math.min(4.5, Math.max(2, size * 0.066))

  function place(index: number) {
    return {
      left:
        size / 2 +
        (cells === 1 || (cells === 3 && index === 2) ? 0 : ((index % 2 === 0 ? -1 : 1) * pitch) / 2),
      top: size / 2 + (cells <= 2 ? 0 : ((index < 2 ? -1 : 1) * pitch) / 2),
    }
  }

  return (
    <span
      aria-label={tr('{count} members', { count })}
      data-slot="group-avatar"
      className="relative inline-grid shrink-0 isolate place-items-center"
      style={{ width: size, height: size }}
    >
      {count === 0 && <UsersRound className="text-muted-foreground" />}
      {isThinking(mood) && <ThinkingDots size={size} className={cells === 2 ? 'top-[10%]' : '-top-1'} />}
      {cells > 1 && (
        <svg aria-hidden width="0" height="0" className="absolute">
          <defs>
            <filter id={ring} x="-60%" y="-60%" width="220%" height="220%" colorInterpolationFilters="sRGB">
              <feGaussianBlur in="SourceAlpha" stdDeviation={outline / 2} result="fur" />
              <feComponentTransfer in="fur" result="silhouette">
                <feFuncA type="linear" slope={8} intercept={-2.4} />
              </feComponentTransfer>
              <feMorphology in="silhouette" operator="dilate" radius={outline} result="edge" />
              <feFlood floodColor="var(--face-edge,var(--background))" result="surface" />
              <feComposite in="surface" in2="edge" operator="in" result="underlay" />
              <feComposite in="SourceGraphic" in2="silhouette" operator="in" result="body" />
              <feMerge>
                <feMergeNode in="underlay" />
                <feMergeNode in="body" />
              </feMerge>
            </filter>
          </defs>
        </svg>
      )}
      {profile.members.slice(0, shown).map((id, i) => {
        const bot = profiles.find((profile) => profile.id === id)

        if (!bot) {
          return null
        }

        const scale = bot.avatar.photo ? 0.46 : 0.54
        const diameter = cells === 1 ? size : size * scale

        return (
          <span
            key={id}
            className="absolute grid -translate-1/2 place-items-center"
            style={{
              ...place(i),
              width: diameter,
              height: diameter,
              filter: i ? 'url(#' + ring + ')' : undefined,
            }}
          >
            <Face variant="cluster" value={bot.avatar} size={diameter} phase={i * 1.72} mood={mood} />
          </span>
        )
      })}
      {extra > 0 && (
        <span
          className="absolute grid -translate-1/2 place-content-center rounded-full bg-foreground px-1 font-bold text-background tabular-nums"
          style={{
            ...place(shown),
            fontSize: Math.max(9, size * 0.215),
            height: size * 0.46,
            minWidth: size * 0.46,
            boxShadow: '0 0 0 ' + outline + 'px var(--face-edge,var(--background))',
          }}
        >
          +{extra}
        </span>
      )}
    </span>
  )
}

export { shapes, faces, colors, randomAvatar, Face, ProfileFace }
