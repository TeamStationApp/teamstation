import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { sseOf, streamEvents } from './anthropicStream'

/**
 * A stand-in for the Messages API, for Tess end to end: a real HTTP server
 * that the server's own client calls, answering from a script instead of a
 * model. Nothing leaves the machine and nothing is paid for.
 *
 * Each answer is chosen by the person's last message, the last user turn
 * whose words are theirs rather than a tool's result, and by how many of
 * Tess's answers already follow it in the request: the first answer of an
 * entry may call a tool, and the next one, sent with the tool's result,
 * replies. A request with no tools, a compaction summary or an attachment's
 * description, gets a plain sentence.
 *
 * A request with `stream: true`, as Tess's turns send, is answered as the
 * provider streams, with a short wait before each piece of thinking and
 * text, so an app shows them arriving (an answer may set its own, to be
 * slow enough to stop); summaries and descriptions are not streamed and are
 * answered at once. A stream the server gives up is written no further.
 *
 * A request for a structured answer (`output_config.format`) asks for a game's
 * recap, and is answered with a document of its own, by default one made from
 * the game it was given (`fakeRecap`). A test can hold it, fail it, or say
 * what it answers (`setRecap`). It is kept with the game it was given, and
 * with no usage, which is Tess's to add up.
 *
 * `GET /v1/models/{id}` knows every model, and what each can do, but those a
 * test says it does not (`setUnknown`), which no message is answered with
 * either; `setSlugCheck` fails the question itself.
 *
 * Every request is kept, without the system prompt and the tool
 * definitions, which are the same each time, and served at
 * `GET /__tess/requests`.
 */

export type Block = Record<string, unknown>

export interface FakeMessage {
  role: 'user' | 'assistant'
  content: string | Block[]
}

/** What the server sent, as the test reads it back. */
export interface FakeRequest {
  messages: FakeMessage[]
  /** The tools offered, by name. */
  tools: string[]
  toolChoice?: unknown
  /** The person's words the answer was chosen by. */
  said: string
  /** Tess's answers already in the request after those words. */
  round: number
}

export interface FakeAnswer {
  content: Block[]
  stopReason?: 'end_turn' | 'tool_use'
  /**
   * The wait before each streamed piece of this answer, in place of the
   * server's: a slow one, for a test to stop while it streams.
   */
  delayMs?: number
}

export interface ScriptEntry {
  /** Matched against the person's words. */
  match: RegExp
  /** One answer per round, the last repeated for any later round. */
  rounds: Array<FakeAnswer | ((request: FakeRequest) => FakeAnswer)>
}

export interface FakeCall {
  path: string
  model?: string
  request?: FakeRequest
  /** How the answer ended: `tool_use` when it called a tool. */
  stopReason?: string
  /** It was asked for as a stream. */
  stream?: boolean
  /** The request's length in characters: its system prompt, tools and messages. */
  characters?: number
  /** The game a recap was asked of, listed as the request arrives. */
  recap?: Record<string, any>
  usage?: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens: number
    cache_read_input_tokens: number
  }
}

/** How the recap requests that arrive from now on are answered. */
export interface FakeRecapScript {
  /** Answers none of them until the next `setRecap`. */
  hold?: boolean
  /** A refused status, or the reason a whole answer stopped short. */
  fail?: number | string
  /** The `retry-after` a refused status carries, in seconds. */
  retryAfterSec?: number
  /** The recap written; one made from the game when absent. */
  document?: unknown
}

export interface FakeAnthropic {
  /** The `baseUrl` Tess's settings point at, ending in `/v1`. */
  baseUrl: string
  calls: FakeCall[]
  /**
   * Every `/messages` call's tokens, added up as the usage week stores them:
   * input is fresh input and the cache's writes and reads together.
   */
  totals: () => {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    requests: number
  }
  setScript: (entries: ScriptEntry[]) => void
  /**
   * Scripts the recap requests from now on, or with nothing puts them back
   * to the default answer. Requests held until now are answered as the
   * script they arrived under says, unless this one holds too.
   */
  setRecap: (script?: FakeRecapScript) => void
  /** The model slugs it does not know, in place of those given before. */
  setUnknown: (slugs: readonly string[]) => void
  /** Fails every `GET /v1/models/{id}` with this status; null answers again. */
  setSlugCheck: (status: number | null) => void
  /**
   * Counts a request's tokens by its length, this many to a character, both
   * for `count_tokens` and as the input each answer says it read. Null puts
   * the fixed figures back.
   */
  setTokens: (perCharacter: number | null) => void
  /** What `GET /v1/models/{id}` says the models can do. */
  setCapabilities: (capabilities: unknown) => void
  close: () => Promise<void>
}

/** What a model of today can do, as far as TeamStation asks. */
export const FAKE_CAPABILITIES = {
  effort: {
    supported: true,
    medium: { supported: true },
    high: { supported: true }
  },
  structured_outputs: { supported: true },
  thinking: { supported: true, types: { adaptive: { supported: true } } }
}

/** Each answer's tokens, the same every time so a test can add them up. */
export const FAKE_INPUT_TOKENS = 1200
export const FAKE_OUTPUT_TOKENS = 40

/** A text answer. */
export const text = (words: string): FakeAnswer => ({
  content: [{ type: 'text', text: words }],
  stopReason: 'end_turn'
})

let ids = 0
/** An answer calling one tool, with a sentence before it. */
export const tool = (
  name: string,
  input: Record<string, unknown>,
  words = 'Let me check.'
): FakeAnswer => ({
  content: [
    { type: 'text', text: words },
    { type: 'tool_use', id: `toolu_fake_${(ids += 1)}`, name, input }
  ],
  stopReason: 'tool_use'
})

/** An answer calling several tools at once, as the model may, with a sentence before them. */
export const tools = (
  calls: Array<{ name: string; input: Record<string, unknown> }>,
  words = 'Let me check.'
): FakeAnswer => ({
  content: [
    { type: 'text', text: words },
    ...calls.map(call => ({
      type: 'tool_use',
      id: `toolu_fake_${(ids += 1)}`,
      name: call.name,
      input: call.input
    }))
  ],
  stopReason: 'tool_use'
})

/** `answer` with a summary of her thinking before it, signed as the provider signs. */
export const thought = (summary: string, answer: FakeAnswer): FakeAnswer => ({
  ...answer,
  content: [
    {
      type: 'thinking',
      thinking: summary,
      signature: `fake-signature-${(ids += 1)}`
    },
    ...answer.content
  ]
})

/** The answer when no entry matches: what Tess is for. */
export const FALLBACK =
  'I can help you find things and make changes in TeamStation.'

function blocks(content: string | Block[]): Block[] {
  return typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : content
}

/** The person's last words in a request, and Tess's answers since. */
export function whatWasSaid(messages: FakeMessage[]): {
  said: string
  round: number
} {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]
    if (message.role !== 'user') continue
    const content = blocks(message.content)
    if (content.some(block => block.type === 'tool_result')) continue
    const first = content.find(block => block.type === 'text')
    if (first == null) continue
    return {
      said: String(first.text),
      round: messages.slice(at + 1).filter(later => later.role === 'assistant')
        .length
    }
  }
  return { said: '', round: 0 }
}

/** The script's answer to one request. */
export function answerFor(
  entries: readonly ScriptEntry[],
  request: FakeRequest
): FakeAnswer {
  if (request.tools.length === 0)
    return text('A summary of the conversation so far.')
  const entry = entries.find(candidate => candidate.match.test(request.said))
  const choice = (request.toolChoice ?? {}) as { type?: string }
  if (entry == null || choice.type === 'none') return text(FALLBACK)
  const answer = entry.rounds[Math.min(request.round, entry.rounds.length - 1)]
  return typeof answer === 'function' ? answer(request) : answer
}

/** The most plays a made recap tells of, and the most words of each. */
const RECAP_PLAYS = 12
const RECAP_PLAY_WORDS = 25

/** A valid recap of the game a request gives, one sentence to a play. */
export function fakeRecap(game: Record<string, any>): unknown {
  const side = (one: any): string => `${one?.name} ${one?.score ?? 0}`
  const score = `${side(game.away)}, ${side(game.home)}`
  const plays = ((game.plays ?? []) as Array<{ play: number; text: string }>)
    .slice(0, RECAP_PLAYS)
    .map(({ play, text }) => ({
      text: text.split(/\s+/).slice(0, RECAP_PLAY_WORDS).join(' '),
      kind: 'play',
      plays: [play]
    }))
  return {
    headline: score,
    dateLine: game.date,
    paragraphs: [
      [{ text: `The game ended ${score}.`, kind: 'summary', plays: [] }],
      ...(plays.length === 0 ? [] : [plays])
    ]
  }
}

async function bodyOf(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer))
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw === '' ? {} : (JSON.parse(raw) as Record<string, any>)
}

/** The wait before each streamed piece of thinking or text, by default. */
export const STREAM_DELAY_MS = 60

export async function fakeAnthropic(
  options: {
    host?: string
    /** The port to listen on; any free one by default. */
    port?: number
    script?: ScriptEntry[]
    /** The wait before each streamed piece of thinking or text. */
    streamDelayMs?: number
    /** What each answer says it wrote to and read from the cache; none by default. */
    cacheTokens?: { write: number; read: number }
  } = {}
): Promise<FakeAnthropic> {
  let script = options.script ?? []
  let recap: FakeRecapScript = {}
  const held = new Set<() => void>()
  let unknown: ReadonlySet<string> = new Set()
  let slugCheck: number | null = null
  let perCharacter: number | null = null
  let capabilities: unknown = FAKE_CAPABILITIES
  const delayMs = options.streamDelayMs ?? STREAM_DELAY_MS
  const calls: FakeCall[] = []
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://fake.example.test').pathname
    const send = (status: number, value: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.method === 'GET' && path === '/__tess/requests') {
      send(200, calls)
      return
    }
    const asked = /^\/v1\/models\/([^/]+)$/.exec(path)?.[1]
    if (req.method === 'GET' && asked != null) {
      const id = decodeURIComponent(asked)
      calls.push({ path, model: id })
      if (slugCheck != null)
        send(slugCheck, { type: 'error', error: { type: 'fake_error' } })
      else if (unknown.has(id))
        send(404, { type: 'error', error: { type: 'not_found_error' } })
      else send(200, { type: 'model', id, lifecycle: 'active', capabilities })
      return
    }
    if (req.method !== 'POST' || !path.startsWith('/v1/messages')) {
      send(404, { type: 'error', error: { type: 'not_found_error' } })
      return
    }
    bodyOf(req)
      .then(async body => {
        if (unknown.has(String(body.model))) {
          calls.push({ path, model: body.model })
          send(404, { type: 'error', error: { type: 'not_found_error' } })
          return
        }
        const characters = JSON.stringify([
          body.system,
          body.tools,
          body.messages
        ]).length
        const counted = (fixed: number): number =>
          perCharacter == null ? fixed : Math.ceil(characters * perCharacter)
        if (path === '/v1/messages/count_tokens') {
          calls.push({ path, model: body.model, characters })
          send(200, { input_tokens: counted(2000) })
          return
        }
        if (body.output_config?.format != null) {
          const { hold, fail, retryAfterSec, document } = recap
          const game = JSON.parse(String(body.messages?.[0]?.content))
          calls.push({ path, model: body.model, recap: game })
          if (hold === true)
            await new Promise<void>(resolve => held.add(resolve))
          if (typeof fail === 'number') {
            if (retryAfterSec != null)
              res.setHeader('retry-after', String(retryAfterSec))
            send(fail, { type: 'error', error: { type: 'fake_error' } })
            return
          }
          send(200, {
            id: `msg_fake_${calls.length}`,
            type: 'message',
            role: 'assistant',
            model: body.model,
            content: [
              {
                type: 'text',
                text: JSON.stringify(document ?? fakeRecap(game))
              }
            ],
            stop_reason: fail ?? 'end_turn',
            usage: {
              input_tokens: FAKE_INPUT_TOKENS,
              output_tokens: FAKE_OUTPUT_TOKENS
            }
          })
          return
        }
        const messages = (body.messages ?? []) as FakeMessage[]
        const request: FakeRequest = {
          messages,
          tools: ((body.tools ?? []) as Array<{ name: string }>).map(
            one => one.name
          ),
          ...(body.tool_choice == null ? {} : { toolChoice: body.tool_choice }),
          ...whatWasSaid(messages)
        }
        const answer = answerFor(script, request)
        const usage = {
          input_tokens: counted(FAKE_INPUT_TOKENS),
          output_tokens: FAKE_OUTPUT_TOKENS,
          cache_creation_input_tokens: options.cacheTokens?.write ?? 0,
          cache_read_input_tokens: options.cacheTokens?.read ?? 0
        }
        calls.push({
          path,
          model: body.model,
          characters,
          request,
          stopReason: answer.stopReason ?? 'end_turn',
          usage,
          ...(body.stream === true ? { stream: true } : {})
        })
        const message = {
          id: `msg_fake_${calls.length}`,
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: answer.content,
          stop_reason: answer.stopReason ?? 'end_turn',
          usage
        }
        if (body.stream !== true) {
          send(200, message)
          return
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache'
        })
        // The server gave the call up (a stop): nothing more is written.
        let closed = false
        res.on('close', () => {
          closed = true
        })
        const wait = answer.delayMs ?? delayMs
        for (const event of streamEvents(message)) {
          if (event.type === 'content_block_delta' && wait > 0)
            await new Promise(resolve => setTimeout(resolve, wait))
          if (closed || res.destroyed) return
          res.write(sseOf(event))
        }
        res.end()
      })
      .catch((error: unknown) => {
        send(400, {
          type: 'error',
          error: { type: 'invalid_request_error', message: String(error) }
        })
      })
  })
  const host = options.host ?? '127.0.0.1'
  server.listen(options.port ?? 0, host)
  await new Promise<void>(resolve => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://${host}:${port}/v1`,
    calls,
    totals: () => {
      const answered = calls.flatMap(call =>
        call.usage == null ? [] : [call.usage]
      )
      const sum = (
        count: (usage: (typeof answered)[number]) => number
      ): number => answered.reduce((total, usage) => total + count(usage), 0)
      return {
        input: sum(
          usage =>
            usage.input_tokens +
            usage.cache_creation_input_tokens +
            usage.cache_read_input_tokens
        ),
        output: sum(usage => usage.output_tokens),
        cacheRead: sum(usage => usage.cache_read_input_tokens),
        cacheWrite: sum(usage => usage.cache_creation_input_tokens),
        requests: answered.length
      }
    },
    setScript: entries => {
      script = entries
    },
    setRecap: (next = {}) => {
      recap = next
      if (next.hold === true) return
      for (const answer of held) answer()
      held.clear()
    },
    setUnknown: slugs => {
      unknown = new Set(slugs)
    },
    setSlugCheck: status => {
      slugCheck = status
    },
    setTokens: next => {
      perCharacter = next
    },
    setCapabilities: next => {
      capabilities = next
    },
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          error == null ? resolve() : reject(error)
        })
        server.closeAllConnections()
      })
    }
  }
}
