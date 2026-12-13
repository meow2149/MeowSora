import { once } from 'node:events'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

type Reply =
  | string
  | { status: number; error: string }
  | {
      tool: string
      args: object
      reasoning?: string
    }

type Responder = (request: number, input: string, tools: string[]) => Reply | Promise<Reply>

async function serveModel(respond: Responder) {
  let calls = 0
  let failure: Error | undefined

  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    let input = ''

    for await (const chunk of req.setEncoding('utf8')) {
      input += chunk
    }

    const tools = JSON.parse(input).tools?.map((t: { function: { name: string } }) => t.function.name) ?? []
    const n = ++calls
    const answer = await respond(n, input, tools)

    if (typeof answer === 'object' && 'error' in answer) {
      res.writeHead(answer.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: answer.error } }))

      return
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream' })

    function chunk(delta: object, finish_reason: string | null = null) {
      const event = {
        id: 'id' + n,
        object: 'chat.completion.chunk',
        model: 'local',
        created: 1,
        choices: [
          {
            index: 0,
            delta,
            finish_reason,
          },
        ],
        usage: {
          completion_tokens: 4,
          prompt_tokens: 10,
          total_tokens: 14,
        },
      }

      res.write('data: ' + JSON.stringify(event) + '\n\n')
    }

    if (typeof answer === 'string') {
      chunk({ role: 'assistant', content: answer })
      chunk({}, 'stop')
    } else {
      if (answer.reasoning) {
        chunk({
          role: 'assistant',
          reasoning_content: answer.reasoning,
        })
      }

      const fn = {
        name: answer.tool,
        arguments: JSON.stringify(answer.args),
      }

      chunk({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'tool' + n,
            type: 'function',
            function: fn,
          },
        ],
      })

      chunk({}, 'tool_calls')
    }

    res.end('data: [DONE]\n\n')
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      // Surface the original responder failure during teardown, even if the client retries.
      failure ??= error instanceof Error ? error : new Error(String(error))
      res.destroy()
    })
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  function close() {
    server.close()
    server.closeAllConnections()

    if (failure) {
      throw failure
    }
  }

  return {
    baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    close,
  }
}

export { serveModel }
export type { Responder }
