import { tr } from '@shared/i18n'
import type { Prefs } from '@shared/schema'
import { LoaderCircle, RefreshCw } from 'lucide-react'
import { Async, Row, Select } from './controls'
import { call, snapshot, run, useApp } from './state'

type Selection = Pick<Prefs, 'model' | 'thinking'>

type ModelSettingsProps = {
  value: Selection
  update: (changes: Partial<Selection>) => void
  inherit?: boolean
}

function SignIn() {
  const { status, error } = useApp((s) => snapshot(s).codex)

  if (status === 'connecting') {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 motion-safe:animate-spin" />
        {tr('Connecting to Codex…')}
      </p>
    )
  }

  if (status === 'signingIn') {
    return (
      <>
        <p role="status" className="text-sm text-muted-foreground">
          {tr('Finish signing in with ChatGPT in your browser.')}
        </p>
        <Async variant="outline" onClick={() => call('cancelLogin', null)}>
          {tr('Cancel sign-in')}
        </Async>
      </>
    )
  }

  return (
    <>
      {error && (
        <p role="alert" className="max-w-md text-sm wrap-anywhere text-destructive select-text">
          {tr(error)}
        </p>
      )}
      {status === 'error' ? (
        <Async variant="outline" onClick={() => call('refreshCodex', null)}>
          {tr('Retry')}
        </Async>
      ) : (
        <Async onClick={() => call('login', null)}>{tr('Sign in with ChatGPT')}</Async>
      )}
    </>
  )
}

function ModelSettings({ value, update, inherit }: ModelSettingsProps) {
  const { codex, prefs } = useApp(snapshot)
  const { models } = codex
  const defaultModel =
    inherit && prefs.model
      ? models.find((item) => item.id === prefs.model)
      : (models.find((item) => item.isDefault) ?? models[0])
  const current = value.model ? models.find((model) => model.id === value.model) : defaultModel
  const efforts = current?.efforts ?? []
  const effort = inherit && efforts.includes(prefs.thinking) ? prefs.thinking : current?.defaultEffort

  function chooseModel(model: string) {
    const target = model ? models.find((item) => item.id === model) : defaultModel

    update({ model, thinking: target?.efforts.includes(value.thinking) ? value.thinking : '' })
  }

  return (
    <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
      <Row title={tr('Model')}>
        <Select
          label={tr('Model')}
          value={value.model}
          options={[
            ['', defaultModel ? tr('Default · {name}', { name: defaultModel.name }) : tr('Default model')],
            ...models.map((model): [string, string] => [model.id, model.name]),
          ]}
          disabled={!models.length && !value.model}
          onChange={chooseModel}
        />
      </Row>
      <Row title={tr('Thinking level')}>
        <Select
          label={tr('Thinking level')}
          value={efforts.includes(value.thinking) ? value.thinking : ''}
          options={[
            ['', effort ? tr('Default · {name}', { name: tr(effort) }) : tr('Default')],
            ...efforts.map((level): [string, string] => [level, tr(level)]),
          ]}
          disabled={!efforts.length}
          onChange={(thinking) => update({ thinking })}
        />
      </Row>
    </div>
  )
}

function Account() {
  const { codex, prefs } = useApp(snapshot)

  if (codex.status !== 'ready') {
    return (
      <div className="flex flex-col items-start gap-3">
        <SignIn />
      </div>
    )
  }

  return (
    <>
      <div className="flex items-center gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-medium capitalize">ChatGPT {codex.plan}</h3>
          <span className="truncate text-sm text-muted-foreground select-text" title={codex.email}>
            {codex.email}
          </span>
        </div>
        <Async variant="outline" onClick={() => call('logout', null)}>
          {tr('Sign out')}
        </Async>
      </div>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{tr('Defaults for bots')}</h3>
        <Async variant="outline" onClick={() => call('refreshCodex', null)}>
          <RefreshCw /> {tr('Refresh models')}
        </Async>
      </div>
      {codex.error && (
        <p role="alert" className="text-sm wrap-anywhere text-destructive select-text">
          {tr(codex.error)}
        </p>
      )}
      {codex.models.length ? (
        <ModelSettings value={prefs} update={(change) => run(call('settings', { ...prefs, ...change }))} />
      ) : null}
    </>
  )
}

export { Account, SignIn, ModelSettings }
