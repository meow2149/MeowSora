import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

function respond(method, params) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: params.protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: { name: 'fixture', version: '1' },
      }

    case 'tools/list':
      return {
        tools: [
          {
            name: 'echo',
            description: 'Echo a fixed value',
            inputSchema: {
              type: 'object',
              properties: {},
            },
          },
        ],
      }

    case 'resources/list':
      return { resources: [] }
    case 'tools/call':
      return { content: [{ type: 'text', text: 'Echo confirmed' }] }
    default:
      return {}
  }
}

const log = process.argv[2]

appendFileSync(log, 'start\n')

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)

  if (id === undefined) {
    continue
  }

  const result = respond(method, params)

  process.stdout.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      result,
    }) + '\n',
  )
}

appendFileSync(log, 'stop\n')
