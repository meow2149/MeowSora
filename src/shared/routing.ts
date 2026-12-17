import type { Message, Profile } from './schema'

// Only independent mention tokens can dispatch work. Match longer names first.
function parseMentions(members: Profile[], text: string) {
  const ranges: { start: number; end: number }[] = []

  if (!members.length || !text.includes('@')) {
    return { targets: [], ranges }
  }

  // Preserve UTF-16 offsets so the editor highlights exactly what dispatch will use.
  const plain = text.replace(
    /^\s*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s*\1[ \t]*$|(?![\s\S]))|(\x60+)[^\n]*?\2|\[[^\]]*\]\([^)]+\)|(?:\w+:\/\/|www\.)\S+/gim,
    (ignored) => ' '.repeat(ignored.length),
  )

  const sorted = [...members].sort((a, b) => b.name.length - a.name.length)
  const chosen = new Set<string>()
  let everyone = false

  for (const match of plain.matchAll(/(?:^|[\s([{,;:!?，。！？：])@/gu)) {
    const start = match.index + match[0].length - 1

    if (start < (ranges.at(-1)?.end ?? 0)) {
      continue
    }

    const rest = plain.slice(start + 1)

    function complete(name: string) {
      return (
        rest.slice(0, name.length).toLowerCase() === name.toLowerCase() &&
        !/^(?:[\p{L}\p{N}_/-]|\.[\p{L}\p{N}])/u.test(rest.slice(name.length))
      )
    }

    if (complete('everyone')) {
      everyone = true
      ranges.push({ start, end: start + '@everyone'.length })
    } else {
      const target = sorted.find((b) => complete(b.name))

      if (target) {
        chosen.add(target.id)
        ranges.push({ start, end: start + 1 + target.name.length })
      }
    }
  }

  return {
    targets: everyone ? members : members.filter((member) => chosen.has(member.id)),
    ranges,
  }
}

// Only group mentions may precede the skill command. Keep the offset for completion.
function skillToken(members: Profile[], text: string) {
  if (!text.includes('/')) {
    return
  }

  let offset = 0

  for (const { start, end } of parseMentions(members, text).ranges) {
    if (text.slice(offset, start).trim()) {
      break
    }

    offset = end
  }

  const command = /^\s*\/(\S*)/u.exec(text.slice(offset))

  if (command) {
    return { name: command[1], end: offset + command[0].length }
  }
}

function groupMembers(owner: Profile, profiles: Profile[]) {
  return owner.kind === 'group' ? profiles.filter((profile) => owner.members.includes(profile.id)) : []
}

// The composer and worker use the same priority order. Explicit mentions override
// the quoted author, and the group mode applies only when neither selects a member.
function routeMessage(owner: Profile, members: Profile[], text: string, reply?: Pick<Message, 'bot'>) {
  const { targets, ranges } = parseMentions(members, text)

  if (owner.kind === 'bot') {
    return {
      ranges,
      recipients: [owner],
    }
  }

  if (targets.length) {
    return {
      ranges,
      recipients: targets,
    }
  }

  const quoted = members.find((member) => member.id === reply?.bot)

  if (quoted) {
    return {
      ranges,
      recipients: [quoted],
    }
  }

  const recipients = owner.mode === 'Manual' ? [] : members.filter((member) => member.id === owner.lead)

  return {
    ranges,
    recipients,
  }
}

export { groupMembers, parseMentions, routeMessage, skillToken }
