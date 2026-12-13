import { tr } from '@shared/i18n'
import { useState } from 'react'
import type { ComponentProps } from 'react'
import { cn } from 'cn'
import { Brain, FileDiff, FilePen, FileText, Pencil, Terminal, Users, WrapText, Wrench } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Trace as Step } from '@shared/schema'
import { Button } from '@/components/ui/button'
import { useHighlightedCode } from '@/hooks/use-highlighted-code'
import {
  CodeBlock,
  CodeBlockHeader,
  CodeBlockActions,
  CodeBlockTitle,
  CodeBlockCopyButton,
  CodeBlockContent,
  CodeBlockLine,
} from '@/components/ui/code-block'
import {
  Trace,
  TraceLine,
  TraceTitle,
  TraceDescription,
  TraceIcon,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from '@/components/ui/trace'

type CodeProps = {
  lang: string
  value: string
  title?: string
  layout?: 'default' | 'bubble' | 'compact'
  failed?: boolean
}

type ToolAction = [LucideIcon, string, string, string]

type ActivityLineProps = {
  icon: LucideIcon
  title: string
  status?: ComponentProps<typeof TraceLine>['status']
  exitCode?: Step['exitCode']
}

function Code({ lang, value, title, layout = 'default', failed = false }: CodeProps) {
  const compact = layout === 'compact'
  const bubble = layout === 'bubble'
  const [wrap, setWrap] = useState(compact)

  const lines = useHighlightedCode(value, lang)

  return (
    <CodeBlock
      size={compact ? 'sm' : 'default'}
      variant={failed ? 'destructive' : 'default'}
      className={cn(
        'select-text',
        bubble && 'rounded-[inherit] border-0 text-[13px] ring-inset dark:bg-transparent',
      )}
    >
      <CodeBlockHeader className={bubble ? 'pt-2.5' : undefined}>
        <CodeBlockTitle className={bubble ? 'text-xs text-muted-foreground' : undefined}>
          {title || lang || tr('Code')}
        </CodeBlockTitle>
        <CodeBlockActions>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={tr('Wrap lines')}
            aria-pressed={wrap}
            title={tr('Wrap lines')}
            onClick={() => setWrap(!wrap)}
          >
            <WrapText />
          </Button>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap={wrap} className={cn(compact && 'max-h-64', bubble && 'pb-2.5 leading-5')}>
        {lines.map((line, i) => (
          <CodeBlockLine key={i}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}

const tools: Record<string, ToolAction> = {
  read: [FileText, 'Read', 'Reading', 'Read'],
  edit: [FilePen, 'Edit', 'Editing', 'Edited'],
  write: [FilePen, 'Write', 'Writing', 'Wrote'],
  delegate: [Users, 'Assign', 'Assigning', 'Assigned'],
  create_bot: [Users, 'Create', 'Creating', 'Created'],
  remember: [Brain, 'Save', 'Saving', 'Saved'],
}

function isShellTool(tool: string) {
  return tool === 'bash' || tool === 'powershell'
}

function toolAction(tool: string): ToolAction {
  if (isShellTool(tool)) {
    return [Terminal, 'Run', 'Running', 'Ran']
  }

  return Object.hasOwn(tools, tool) ? tools[tool] : [Wrench, 'Use', 'Using', 'Used']
}

function toolTarget(tool: string, args: Record<string, unknown>) {
  if (isShellTool(tool) && typeof args.command === 'string') {
    return args.command
  }
  if (typeof args.path === 'string') {
    return args.path
  }

  switch (tool) {
    case 'delegate':
      return tr('group tasks')
    case 'remember':
      return tr('memory')
    case 'create_bot':
      return tr('bot')
    default:
      return tool
  }
}

function ToolInput({ step, args }: { step: Step; args: Record<string, unknown> }) {
  if (isShellTool(step.tool) && typeof args.command === 'string' && Object.keys(args).length === 1) {
    return <Code layout="compact" title={tr('Command')} lang={step.tool} value={args.command} />
  }

  if (step.tool === 'write' && typeof args.path === 'string' && typeof args.content === 'string') {
    return (
      <Code
        layout="compact"
        title={args.path}
        lang={args.path.split('.').pop() || 'text'}
        value={args.content}
      />
    )
  }

  return <Code layout="compact" title={tr('Input')} lang="json" value={step.input} />
}

function toolDetails(step: Step) {
  let args: Record<string, unknown> = {}

  try {
    args = JSON.parse(step.input) ?? {}
  } catch {
    // Truncated arguments may be incomplete JSON. Display the original input below.
  }

  const [icon, verb, running, done] = toolAction(step.tool)

  const target = toolTarget(step.tool, args)
  let action = tr(done)

  if (step.state === 'Running') {
    action = tr(running)
  } else if (step.state === 'Failed') {
    action = tr('Failed to {action}', { action: tr(verb).toLowerCase() })
  } else if (step.state === 'Interrupted') {
    action = tr('Interrupted {action}', { action: tr(running).toLowerCase() })
  }

  return {
    icon,
    title: action + ' ' + target,
    args,
  }
}

function ActivityLine({ icon: Icon, title, status, exitCode }: ActivityLineProps) {
  return (
    <TraceLine
      className="min-h-6 gap-1.5 text-[13px] leading-5 data-[status=pending]:opacity-100"
      status={status}
    >
      <TraceIcon>
        <Icon className="size-3.5" />
      </TraceIcon>
      <TraceTitle title={title}>{title}</TraceTitle>
      {exitCode != null && (
        <TraceDescription className="text-xs text-muted-foreground">
          {tr('Exit {code}', { code: exitCode })}
        </TraceDescription>
      )}
    </TraceLine>
  )
}

function TraceStep({
  step,
  folder,
  showChange,
}: {
  step: Step
  folder?: string
  showChange: (id: string) => void
}) {
  if (step.kind === 'reasoning') {
    const ms = step.durationMs ?? 0
    const title =
      ms < 1000 ? tr('Thought for <1s') : tr('Thought for {seconds}s', { seconds: Math.round(ms / 1000) })

    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <ActivityLine icon={Brain} title={title} />
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="mt-1 max-h-64 overflow-auto pl-3.5 whitespace-pre-wrap wrap-anywhere select-text">
          {step.output}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    )
  }

  const { icon, title, args } = toolDetails(step)
  const changeId = step.change
  const failed = step.state === 'Failed'
  const progress = step.state === 'Running' ? 'running' : undefined

  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <ActivityLine
          icon={icon}
          title={title}
          status={failed ? 'error' : progress}
          exitCode={step.exitCode}
        />
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="mt-1 flex flex-col items-start gap-2 pl-3.5 wrap-anywhere select-text">
        {folder && <p className="text-xs">{folder}</p>}
        {step.input && <ToolInput step={step} args={args} />}
        {step.output && (
          <Code
            layout="compact"
            title={failed ? tr('Error') : tr('Output')}
            failed={failed}
            lang={isShellTool(step.tool) ? 'ansi' : 'text'}
            value={step.output}
          />
        )}
        {isShellTool(step.tool) && (
          <p className="text-xs">
            {tr(step.tracking ?? 'No restorable snapshot was recorded for this command.')}
          </p>
        )}
        {step.changes?.map((change) => (
          <Button
            key={change.id}
            variant="outline"
            size="sm"
            className="max-w-full"
            onClick={() => showChange(change.id)}
          >
            <FileDiff />
            <span className="truncate">{change.path}</span>
          </Button>
        ))}
        {changeId && (
          <Button size="sm" variant="outline" onClick={() => showChange(changeId)}>
            <FileDiff /> {tr('View changes')}
          </Button>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function ActivityTrace({
  steps,
  folder,
  status,
  showChange,
}: {
  steps?: Step[]
  folder?: string
  status?: string
  showChange: (id: string) => void
}) {
  const busy = status && (status === 'Paused' || !steps?.some((step) => step.state === 'Running'))

  if (!steps?.length && !busy) {
    return null
  }

  return (
    <Trace className="gap-0.5 text-[13px]">
      {steps?.map((step) => (
        <TraceStep key={step.id} step={step} folder={folder} showChange={showChange} />
      ))}
      {busy && status && (
        <ActivityLine
          icon={status === 'Writing' ? Pencil : Brain}
          title={tr(status)}
          status={status === 'Paused' ? 'pending' : 'running'}
        />
      )}
    </Trace>
  )
}

export { Code, ActivityTrace }
