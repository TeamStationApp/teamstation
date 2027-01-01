import {
  asRecapDocument,
  type RecapDocument,
  validateRecap
} from '../../common/gameRecap'
import { modelSettingLabel } from '../../common/modelSettings'
import type { AnthropicProvider } from '../serverConfig'
import type { RecapInput } from './input'
import { recapPrompt } from './prompt'

/** What a request and its answer may hold together, in tokens. */
export const RECAP_CONTEXT_TOKENS = 200_000
export const RECAP_MAX_TOKENS = 16_000
const DEADLINE_MS = 5 * 60_000
/** English and JSON run at three to four, so this estimates high. */
const CHARACTERS_PER_TOKEN = 2
/** `count_tokens` is not given the answer's schema, which the model reads. */
const SCHEMA_TOKENS = 1_000

/** The answer's shape. Its limits are `validateRecap`'s: the API takes none. */
const RECAP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'dateLine', 'paragraphs'],
  properties: {
    headline: { type: 'string' },
    dateLine: { type: 'string' },
    paragraphs: {
      type: 'array',
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text', 'kind', 'plays'],
          properties: {
            text: { type: 'string' },
            kind: { type: 'string', enum: ['play', 'summary', 'totals'] },
            plays: { type: 'array', items: { type: 'integer' } }
          }
        }
      }
    }
  }
}

/**
 * Whose failure it was. `game`: this game's plays would fail again. `outside`:
 * the key, the provider or the network, so a later try may do.
 */
export type RecapCause = 'game' | 'outside'

export type RecapOutcome =
  | { kind: 'written'; document: RecapDocument }
  | { kind: 'failed'; cause: RecapCause; reason: string }
  /** The provider has no room now: no attempt was used. */
  | { kind: 'busy'; status: number; retryAfterMs: number | null }

/** What an attempt is logged as: nothing of the game but its id. */
export interface RecapAttempt {
  gameId: string
  attempt: number
}

export interface RecapCall extends RecapAttempt {
  input: RecapInput
  /** Whether it is a softball game, which its prompt then says. */
  softball?: boolean
  /** The Anthropic model slug to write it with. */
  model: string
  /** Ends the call early: the server is stopping. */
  signal?: AbortSignal
}

export interface RecapWriterDeps {
  fetch?: typeof fetch
  log?: (line: string) => void
  now?: () => number
}

export type RecapWriter = (call: RecapCall) => Promise<RecapOutcome>

interface Answered {
  outcome: RecapOutcome
  status?: number
  stopReason?: string
  tokensIn?: number
  tokensOut?: number
}

const failed = (cause: RecapCause, reason: string): RecapOutcome => ({
  kind: 'failed',
  cause,
  reason
})

/** The answers that say this game's plays cannot be written up. */
const GAME_STOPS: ReadonlySet<string> = new Set([
  'refusal',
  'max_tokens',
  'schema_enforcement_failed',
  'model_context_window_exceeded'
])

/**
 * `retry-after`, in seconds or as a date, or null for neither. One of no wait
 * at all, 0 or a date gone by, is null too: the worker then waits by itself,
 * longer each time, rather than asking a busy provider again every second.
 */
function retryAfterMs(response: Response, now: number): number | null {
  const value = response.headers.get('retry-after')?.trim() ?? ''
  const wait = /^\d+(?:\.\d+)?$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - now
  return wait > 0 ? wait : null
}

/** What an answer that is not a 2xx came to. */
function refused(response: Response, now: number): RecapOutcome {
  const { status } = response
  if (status === 429 || status === 529)
    return { kind: 'busy', status, retryAfterMs: retryAfterMs(response, now) }
  return failed(
    'outside',
    status === 404
      ? `HTTP 404: check "${modelSettingLabel('recapSlug')}" on Node administration`
      : `HTTP ${status}`
  )
}

interface Message {
  stop_reason?: unknown
  content?: unknown
  usage?: { input_tokens?: unknown; output_tokens?: unknown }
}

const count = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined

/** The text of the last text block: thinking and earlier text come before. */
function lastText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const block = (content as Array<{ type?: unknown; text?: unknown } | null>)
    .filter(each => each?.type === 'text')
    .at(-1)
  return typeof block?.text === 'string' ? block.text : undefined
}

function read(message: Message, input: RecapInput): RecapOutcome {
  const stop = message.stop_reason
  if (typeof stop === 'string' && GAME_STOPS.has(stop))
    return failed('game', stop)
  if (stop !== 'end_turn') return failed('outside', 'unexpected stop reason')
  let document: RecapDocument
  try {
    document = asRecapDocument(JSON.parse(lastText(message.content) ?? ''))
  } catch {
    // What was thrown may quote the text, so it is not passed on.
    return failed('game', 'the answer is not a recap')
  }
  try {
    return {
      kind: 'written',
      document: validateRecap(document, {
        dateLine: input.date,
        plays: new Set(input.plays.map(({ play }) => play))
      })
    }
  } catch (error) {
    // `validateRecap` names the rule it broke, and never the text.
    return failed('game', (error as Error).message)
  }
}

/**
 * Writes a game's recap with one request to the Messages API. It never
 * throws: every way it can end is an outcome, and each attempt is logged with
 * no input, text or name.
 */
export function recapWriter(
  settings: AnthropicProvider | null,
  deps: RecapWriterDeps = {}
): RecapWriter {
  const {
    fetch: fetcher = fetch,
    log = line => {
      console.log(line)
    },
    now = Date.now
  } = deps

  async function ask(
    { apiKey, baseUrl }: AnthropicProvider,
    { input, softball, model, signal }: RecapCall
  ): Promise<Answered> {
    const deadline = AbortSignal.timeout(DEADLINE_MS)
    const stop = signal == null ? deadline : AbortSignal.any([signal, deadline])
    const post = async (path: string, body: unknown): Promise<Response> =>
      await fetcher(`${baseUrl.replace(/\/+$/, '')}/${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          'x-api-key': apiKey
        },
        body: JSON.stringify(body),
        signal: stop
      })
    const system = recapPrompt(softball === true)
    const prompt = {
      model,
      system,
      messages: [{ role: 'user', content: JSON.stringify(input) }]
    }
    const room = RECAP_CONTEXT_TOKENS - RECAP_MAX_TOKENS
    const characters = system.length + prompt.messages[0].content.length
    if (characters / CHARACTERS_PER_TOKEN + SCHEMA_TOKENS > room) {
      const counted = await post('messages/count_tokens', prompt)
      const { status } = counted
      if (!counted.ok) return { outcome: refused(counted, now()), status }
      const tokensIn = count(
        ((await counted.json()) as { input_tokens?: unknown } | null)
          ?.input_tokens
      )
      if (tokensIn == null)
        return { outcome: failed('outside', 'no token count'), status }
      if (tokensIn + SCHEMA_TOKENS > room)
        return {
          outcome: failed('game', 'the input is over the context limit'),
          status,
          tokensIn
        }
    }
    const response = await post('messages', {
      ...prompt,
      max_tokens: RECAP_MAX_TOKENS,
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: RECAP_SCHEMA }
      }
    })
    const { status } = response
    if (!response.ok) return { outcome: refused(response, now()), status }
    const message = ((await response.json()) ?? {}) as Message
    return {
      outcome: read(message, input),
      status,
      ...(typeof message.stop_reason === 'string'
        ? { stopReason: message.stop_reason }
        : {}),
      tokensIn: count(message.usage?.input_tokens),
      tokensOut: count(message.usage?.output_tokens)
    }
  }

  return async call => {
    const started = now()
    let answered: Answered
    if (settings == null) answered = { outcome: failed('outside', 'no key') }
    else
      try {
        answered = await ask(settings, call)
      } catch {
        // The network, the deadline, or a body that does not read as JSON.
        answered = { outcome: failed('outside', 'no readable answer') }
      }
    const { outcome } = answered
    log(
      `recap ${JSON.stringify({
        gameId: call.gameId,
        attempt: call.attempt,
        outcome: outcome.kind,
        status: answered.status,
        stopReason: answered.stopReason,
        ...(outcome.kind === 'failed'
          ? { cause: outcome.cause, reason: outcome.reason }
          : {}),
        tokensIn: answered.tokensIn,
        tokensOut: answered.tokensOut,
        ms: now() - started
      })}`
    )
    return outcome
  }
}
