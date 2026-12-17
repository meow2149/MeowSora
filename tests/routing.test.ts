import { it, expect } from 'vitest'
import { newProfile } from '../src/shared/schema'
import { routeMessage, parseMentions, skillToken } from '../src/shared/routing'

it('routes an unaddressed group message to its lead and honors explicit mentions', () => {
  const sora = { ...newProfile(), name: 'Sora' }
  const lead = { ...newProfile(), name: 'Nova' }
  const bots = [sora, lead]

  const group = {
    ...newProfile('group'),
    members: [sora.id, lead.id],
    lead: lead.id,
  }

  expect(routeMessage(group, bots, 'start').recipients).toEqual([lead])
  expect(routeMessage(group, bots, '@Sora test').recipients).toEqual([sora])
})

it('prioritizes mentions over quoted members and defaults to the coordinator', () => {
  const lead = { ...newProfile(), name: 'Sora' }
  const expert = { ...newProfile(), name: 'Nova' }
  const bots = [lead, expert]

  const group = {
    ...newProfile('group'),
    mode: 'Coordinator' as const,
    lead: lead.id,
    members: [lead.id, expert.id],
  }

  const reply = { bot: expert.id }

  expect(routeMessage(group, bots, '@Sora check', reply)).toMatchObject({
    recipients: [lead],
  })
  expect(routeMessage(group, bots, 'check', reply)).toMatchObject({
    recipients: [expert],
  })
  expect(routeMessage(group, bots, 'check', { bot: '' })).toMatchObject({
    recipients: [lead],
  })
})

it('does not dispatch mailboxes, links, code or partial names to group members', () => {
  const sora = { ...newProfile(), name: 'Sora' }
  const short = { ...newProfile(), name: 'Code' }
  const full = { ...newProfile(), name: 'Code Reviewer' }
  const roster = [sora, short, full]

  const group = {
    ...newProfile('group'),
    mode: 'Manual' as const,
    members: roster.map((x) => x.id),
  }

  for (const text of [
    'help@everyone.example',
    'hello@Sora',
    'https://host.test/@everyone',
    '`@Sora`',
    '```\n@everyone\n```',
    '~~~ts\n@Sora\n~~~',
    '@Sora.dev',
    '@Soras',
    '[@everyone](http://example.com)',
    '@everyone-else',
  ]) {
    expect(routeMessage(group, roster, text).recipients, text).toEqual([])
  }

  expect(routeMessage(group, roster, '@Code Reviewer, please check this.').recipients).toEqual([full])
  expect(routeMessage(group, roster, '@Sora @Code!').recipients).toEqual([sora, short])
  expect(routeMessage(group, roster, 'Please respond, @everyone.').recipients).toEqual(roster)

  const draft = '🧑‍💻 İ `@Code` 邮箱 help@Sora.com\n@code reviewer，@Sora！ @everyone @code'
  const { targets: recipients, ranges } = parseMentions(roster, draft)

  expect(recipients).toEqual(roster)

  expect(ranges.map(({ start, end }) => draft.slice(start, end))).toEqual([
    '@code reviewer',
    '@Sora',
    '@everyone',
    '@code',
  ])

  expect(parseMentions([], draft).ranges).toEqual([])
})

it('matches skill commands only at the start or directly after leading group mentions', () => {
  const members = [
    { ...newProfile(), name: 'Code Reviewer' },
    { ...newProfile(), name: 'Sora' },
  ]

  for (const prefix of ['', '  ', '@everyone ', '@Code Reviewer @Sora ', '@Sora\n']) {
    expect(skillToken(members, prefix + '/proof check')).toEqual({
      name: 'proof',
      end: prefix.length + '/proof'.length,
    })
  }

  expect(skillToken(members, '@Sora /')).toEqual({ name: '', end: 7 })
  expect(skillToken([], '@Sora /proof')).toBeUndefined()

  for (const draft of ['@Unknown /proof', 'Check @Sora /proof', '@Sora look /proof', '@Sora `/proof`']) {
    expect(skillToken(members, draft)).toBeUndefined()
  }
})
