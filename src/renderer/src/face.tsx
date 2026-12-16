import { BloubBot } from '@meowsora/bloub'
import type { ExpressionId } from '@meowsora/bloub'
import { PlushBot } from '@meowsora/bloub/plush'
import type { PlushState } from '@meowsora/bloub/plush'
import { memo, useId, useState, useSyncExternalStore } from 'react'
import { cn } from 'cn'
import { UsersRound } from 'lucide-react'
import { tr } from '@shared/i18n'
import type { Avatar } from '@shared/avatar'
import type { Profile } from '@shared/schema'

type Props = {
  value: Avatar
  size?: number
  mood?: string
  working?: boolean
  variant?: 'default' | 'preview' | 'cluster' | 'message'
  phase?: number
}

const expressions: Partial<Record<string, ExpressionId>> = {
  read: 'attentive',
  edit: 'proud',
  write: 'proud',
  bash: 'excited',
  powershell: 'excited',
  delegate: 'curious',
  Failed: 'sad',
  Completed: 'happy',
  Waiting: 'curious',
  grep: 'curious',
  find: 'curious',
  review: 'attentive',
  Writing: 'attentive',
  Connecting: 'attentive',
  Thinking: 'attentive',
  Running: 'attentive',
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

function subscribeToMotionPreference(notify: () => void) {
  reducedMotion.addEventListener('change', notify)

  return () => reducedMotion.removeEventListener('change', notify)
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

function plushState(mood: string): PlushState {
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

function AnimatedFace({ value, size, mood, variant, phase }: Required<Omit<Props, 'working'>>) {
  const [hovered, setHovered] = useState(false)
  const reduced = useSyncExternalStore(subscribeToMotionPreference, () => reducedMotion.matches)
  const wink = hovered && !reduced
  const cluster = variant === 'cluster'
  const flatState = mood === 'Connecting' ? 'swirl' : 'idle'
  const common = {
    size,
    color: value.color,
    shape: value.shape,
    expression: expressions[mood] ?? value.face,
    initialPhase: phase,
    fps: 30,
    frozenAt: reduced ? 1 : undefined,
    className: cn(
      'overflow-visible',
      (variant === 'default' || variant === 'preview') && 'scale-110',
      variant === 'message' && 'scale-155',
      cluster && 'size-[128%] -translate-y-[11%]',
      cluster && !value.flat && 'scale-[1.15]',
    ),
  }

  return (
    <span
      className="inline-grid size-full place-items-center"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      {value.flat ? (
        <BloubBot {...common} state={wink ? 'wink' : flatState} />
      ) : (
        <PlushBot
          {...common}
          transition={variant === 'preview' ? 'cut' : undefined}
          eyeScale={!cluster && size < 50 ? 1.18 : 1}
          state={wink ? 'wink' : plushState(mood)}
        />
      )}
    </span>
  )
}

const Face = memo(function Face({
  value,
  size = 38,
  mood = 'Idle',
  working = isThinking(mood),
  variant = 'default',
  phase = 0,
}: Props) {
  const { color, photo } = value

  return (
    <span
      aria-hidden
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {photo ? (
        <img className="size-full rounded-full object-cover" src={photo} alt="" />
      ) : (
        <AnimatedFace value={value} size={size} mood={mood} variant={variant} phase={phase} />
      )}
      {variant !== 'cluster' && working && (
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

export { Face, ProfileFace }
