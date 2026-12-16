import { Empty, EmptyTitle, EmptyDescription, EmptyHeader } from '@/components/ui/empty'
import { tr } from '@shared/i18n'
import { useState } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'
import {
  Select as SelectRoot,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { cn } from 'cn'
import { modelKey } from '@shared/schema'
import type { Connection } from '@shared/schema'
import { error, useApp, navigate } from './state'

type Choice =
  | {
      label: string
      icon?: LucideIcon
      danger?: boolean
      action: () => void
      disabled?: boolean
    }
  | false
  | null
  | 'line'
  | undefined

// 2px of top padding centers controls at y=20, matching macOS window buttons at y=13.
const titleBar =
  'drag-bar flex h-[38px] shrink-0 items-center bg-chrome pt-0.5 [--face-edge:var(--chrome)] [&_button[data-slot=button]_svg]:stroke-2'

function Navigation() {
  const back = useApp((s) => s.back.some((id) => id !== s.thread))
  const forward = useApp((s) => s.forward.some((id) => id !== s.thread))

  return (
    <div className="flex items-center gap-[3px]">
      <Icon
        size="icon-sm"
        icon={ChevronLeft}
        disabled={!back}
        label={tr('Back')}
        onClick={() => navigate('back')}
      />
      <Icon
        size="icon-sm"
        icon={ChevronRight}
        disabled={!forward}
        label={tr('Forward')}
        onClick={() => navigate('forward')}
      />
    </div>
  )
}

function Icon({
  icon: Icon,
  size = 'icon',
  label,
  tooltipSide,
  onClick,
  active,
  disabled,
  className,
}: {
  icon: LucideIcon
  size?: 'icon' | 'icon-xs' | 'icon-sm'
  label: string
  tooltipSide?: 'top' | 'bottom'
  onClick?: () => void
  active?: boolean
  disabled?: boolean
  className?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size={size}
            variant="ghost"
            className={cn('text-muted-foreground', active && 'bg-accent text-foreground', className)}
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{label}</TooltipContent>
    </Tooltip>
  )
}

function Menu({
  items,
  children,
  align = 'end',
}: {
  items: Choice[]
  children: ReactElement
  align?: 'start' | 'end'
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={children} />
      <DropdownMenuContent
        align={align}
        sideOffset={6}
        collisionPadding={12}
        className="max-h-[min(24rem,var(--available-height))] min-w-48 max-w-80"
      >
        <DropdownMenuGroup>
          {items.map((x, i) => {
            if (!x) {
              return null
            }
            if (x === 'line') {
              return <DropdownMenuSeparator key={i} />
            }

            return (
              <DropdownMenuItem
                key={i}
                disabled={x.disabled}
                title={x.label}
                className="min-h-8 gap-2 px-2 py-1.5"
                variant={x.danger ? 'destructive' : 'default'}
                onClick={x.action}
              >
                {x.icon && <x.icon />}
                <span className="truncate">{x.label}</span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Modal({
  title,
  children,
  close,
  className,
  initialFocus,
}: {
  title: string
  children: ReactNode
  close: () => void
  initialFocus?: RefObject<HTMLElement | null>
  className?: string
}) {
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) {
          close()
        }
      }}
    >
      <DialogContent
        initialFocus={initialFocus}
        className={cn('flex max-h-[90vh] flex-col gap-4 overflow-auto p-6 sm:max-w-lg', className)}
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">MeowSora · {title}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Field className="min-w-0 gap-1.5">
      <FieldLabel>{title}</FieldLabel>
      {children}
    </Field>
  )
}

function Select<Value extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
}: {
  value: Value
  onChange: (value: Value) => void
  options: [Value, string][]
  label: string
  disabled?: boolean
}) {
  const items = options.map(([value, label]) => ({ value, label }))
  const selected = items.find((item) => item.value === value)

  return (
    <SelectRoot
      disabled={disabled || !items.length}
      items={items}
      value={selected?.value ?? null}
      onValueChange={(next) => {
        if (next !== null) {
          onChange(next)
        }
      }}
    >
      <SelectTrigger
        aria-label={label}
        title={selected?.label}
        className="w-full min-w-0 shrink-0 text-left"
      >
        <SelectValue>
          <span className="block min-w-0 truncate">
            {selected?.label ?? (value ? tr('Model unavailable') : tr('Select…'))}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        alignItemWithTrigger={false}
        align="start"
        collisionPadding={12}
        className="max-h-[min(19rem,var(--available-height))] max-w-[90vw]"
      >
        <SelectGroup>
          {items.map(({ value, label }) => (
            <SelectItem
              key={value}
              value={value}
              label={label}
              title={label}
              className="min-h-8 gap-2 py-1.5 pl-2"
            >
              {label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </SelectRoot>
  )
}

function modelOptions(list: Connection[]): [string, string][] {
  return list.flatMap((c) =>
    c.models.map((m): [string, string] => [
      modelKey(c.id, m),
      c.name +
        (list.filter((v) => v.name === c.name).length > 1 ? ' #' + c.id.slice(0, 7) : '') +
        ' / ' +
        m,
    ]),
  )
}

function Async({
  children,
  onClick,
  disabled,
  variant = 'default',
}: {
  children: ReactNode
  onClick: () => Promise<unknown>
  disabled?: boolean
  variant?: 'default' | 'destructive' | 'outline' | 'secondary'
}) {
  const [busy, setBusy] = useState(false)

  return (
    <Button
      variant={variant}
      disabled={disabled || busy}
      onClick={() => {
        setBusy(true)
        void onClick()
          .catch(error)
          .finally(() => setBusy(false))
      }}
    >
      {busy && <LoaderCircle className="animate-spin" />}
      {children}
    </Button>
  )
}

function Blank({ title, detail }: { title: string; detail?: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {detail && <EmptyDescription>{detail}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  )
}

export { titleBar, Navigation, Icon, Menu, Modal, Row, Select, modelOptions, Async, Blank }
export type { Choice }
