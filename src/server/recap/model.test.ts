import { expect } from 'chai'
import { before, describe, it } from 'mocha'

import type { RecapDocument } from '../../common/gameRecap'
import { recapInputOf, tieGame } from '../../test/recapGames'
import type { RecapInput } from './input'
import {
  RECAP_CONTEXT_TOKENS,
  RECAP_MAX_TOKENS,
  type RecapOutcome,
  recapWriter
} from './model'
import { RECAP_PROMPT, recapPrompt } from './prompt'

interface Sent {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
  signal: AbortSignal
}

const settings = {
  apiKey: 'placeholder-key',
  baseUrl: 'https://model.example.test/v1/'
}
const written: RecapDocument = {
  headline: 'Harbor Hawks and Valley Pines Play to a Tie',
  dateLine: 'April 18, 2026',
  paragraphs: [
    [{ text: 'Juan S homered to open the game.', kind: 'play', plays: [0] }]
  ]
}
const answer = (over: Record<string, unknown> = {}): Response =>
  Response.json({
    stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '' },
      { type: 'text', text: 'Here it is.' },
      { type: 'text', text: JSON.stringify(written) }
    ],
    usage: { input_tokens: 9000, output_tokens: 800 },
    ...over
  })
const saying = (value: unknown): Response =>
  answer({
    content: [
      {
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value)
      }
    ]
  })

describe('recap model', function () {
  let input: RecapInput

  before(async function () {
    input = recapInputOf(await tieGame())
  })

  /** One attempt, answered in turn by `answers`. */
  async function attempt(
    answers: Array<Response | Error>,
    options: {
      input?: RecapInput
      softball?: boolean
      signal?: AbortSignal
      key?: null
    } = {}
  ): Promise<{ outcome: RecapOutcome; sent: Sent[]; lines: string[] }> {
    const sent: Sent[] = []
    const lines: string[] = []
    const fetcher = (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(init.body as string),
        signal: init.signal!
      })
      init.signal!.throwIfAborted()
      const next = answers.shift()
      if (next == null) throw new Error('Asked once too often')
      if (next instanceof Error) throw next
      return next
    }) as typeof fetch
    const write = recapWriter(options.key === null ? null : settings, {
      fetch: fetcher,
      log: line => lines.push(line),
      now: () => Date.parse('2026-04-19T02:00:00Z')
    })
    const outcome = await write({
      gameId: 'gam_demo',
      attempt: 2,
      input: options.input ?? input,
      softball: options.softball,
      model: 'claude-demo-1',
      signal: options.signal
    })
    return { outcome, sent, lines }
  }
  const failure = (
    cause: 'game' | 'outside',
    reason: string
  ): RecapOutcome => ({
    kind: 'failed',
    cause,
    reason
  })

  it('sends one request with exactly these fields, and reads the last text block', async function () {
    const { outcome, sent } = await attempt([answer()])
    expect(outcome).deep.equals({ kind: 'written', document: written })
    expect(sent).lengthOf(1)
    const [{ url, headers, body, signal }] = sent
    expect(url).equals('https://model.example.test/v1/messages')
    expect(headers).deep.equals({
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'placeholder-key'
    })
    expect(signal).instanceOf(AbortSignal)
    const sentence = {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'kind', 'plays'],
      properties: {
        text: { type: 'string' },
        kind: { type: 'string', enum: ['play', 'summary', 'totals'] },
        plays: { type: 'array', items: { type: 'integer' } }
      }
    }
    expect(body).deep.equals({
      model: 'claude-demo-1',
      max_tokens: 16000,
      system: RECAP_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(input) }],
      output_config: {
        effort: 'medium',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['headline', 'dateLine', 'paragraphs'],
            properties: {
              headline: { type: 'string' },
              dateLine: { type: 'string' },
              paragraphs: {
                type: 'array',
                items: { type: 'array', items: sentence }
              }
            }
          }
        }
      }
    })
  })

  it('asks for a softball game’s recap in the softball prompt', async function () {
    const { sent } = await attempt([answer(), answer()], { softball: true })
    expect(sent[0].body.system).equals(recapPrompt(true))
    expect(sent[0].body.system).not.equals(RECAP_PROMPT)
  })

  it('blames the game for an answer that would come again', async function () {
    for (const stop of [
      'refusal',
      'max_tokens',
      'schema_enforcement_failed',
      'model_context_window_exceeded'
    ])
      expect(
        (await attempt([answer({ stop_reason: stop })])).outcome,
        stop
      ).deep.equals(failure('game', stop))
    expect((await attempt([saying('Not JSON')])).outcome).deep.equals(
      failure('game', 'the answer is not a recap')
    )
    expect((await attempt([answer({ content: [] })])).outcome).deep.equals(
      failure('game', 'the answer is not a recap')
    )
    for (const [wrong, reason] of [
      [{ ...written, headline: undefined }, 'the answer is not a recap'],
      [
        { ...written, dateLine: 'April 19, 2026' },
        'The recap has another date'
      ],
      [
        {
          ...written,
          paragraphs: [[{ text: 'A play.', kind: 'play', plays: [9999] }]]
        },
        'The recap names an unknown play'
      ],
      [
        {
          ...written,
          paragraphs: [
            [{ text: 'word '.repeat(399), kind: 'totals', plays: [] }],
            [{ text: 'Two words.', kind: 'totals', plays: [] }]
          ]
        },
        'The recap is too long'
      ]
    ] as const)
      expect((await attempt([saying(wrong)])).outcome).deep.equals(
        failure('game', reason)
      )
  })

  it('blames nothing in the game for a key, a slug, the provider or the network', async function () {
    expect(
      (await attempt([new Response('no', { status: 404 })])).outcome
    ).deep.equals(
      failure(
        'outside',
        'HTTP 404: check "Game recap Anthropic model slug" on Node administration'
      )
    )
    for (const status of [400, 401, 403, 500, 502, 503])
      expect(
        (await attempt([new Response('no', { status })])).outcome
      ).deep.equals(failure('outside', `HTTP ${status}`))
    for (const stop of ['pause_turn', undefined])
      expect(
        (await attempt([answer({ stop_reason: stop })])).outcome
      ).deep.equals(failure('outside', 'unexpected stop reason'))
    for (const broken of [new TypeError('unreachable'), new Response('<html>')])
      expect((await attempt([broken])).outcome).deep.equals(
        failure('outside', 'no readable answer')
      )
    expect((await attempt([Response.json(null)])).outcome).deep.equals(
      failure('outside', 'unexpected stop reason')
    )
    const stopped = await attempt([answer()], { signal: AbortSignal.abort() })
    expect(stopped.outcome).deep.equals(
      failure('outside', 'no readable answer')
    )
  })

  it('asks nothing without a key', async function () {
    const { outcome, sent } = await attempt([], { key: null })
    expect(outcome).deep.equals(failure('outside', 'no key'))
    expect(sent).deep.equals([])
  })

  it('answers a provider with no room as busy, with when to come back', async function () {
    const busy = async (
      status: number,
      after?: string
    ): Promise<RecapOutcome> =>
      (
        await attempt([
          new Response('', {
            status,
            headers: after == null ? {} : { 'retry-after': after }
          })
        ])
      ).outcome
    const until = (
      status: number,
      retryAfterMs: number | null
    ): RecapOutcome => ({
      kind: 'busy',
      status,
      retryAfterMs
    })
    expect(await busy(429, '12')).deep.equals(until(429, 12000))
    expect(await busy(529, '1.5')).deep.equals(until(529, 1500))
    expect(await busy(529, 'Sun, 19 Apr 2026 02:01:00 GMT')).deep.equals(
      until(529, 60000)
    )
    // No wait at all is none given: the worker's own, which grows.
    expect(await busy(429, 'Sun, 19 Apr 2026 01:00:00 GMT')).deep.equals(
      until(429, null)
    )
    expect(await busy(429, '0')).deep.equals(until(429, null))
    expect(await busy(429)).deep.equals(until(429, null))
    expect(await busy(429, 'soon')).deep.equals(until(429, null))
  })

  describe('near the context limit', function () {
    const room = RECAP_CONTEXT_TOKENS - RECAP_MAX_TOKENS
    let long: RecapInput

    before(function () {
      long = { ...input, venue: 'x'.repeat(room * 2) }
    })

    it('counts a long input, and sends it whole when it fits', async function () {
      const { outcome, sent } = await attempt(
        [Response.json({ input_tokens: room - 1000 }), answer()],
        { input: long }
      )
      expect(outcome.kind).equals('written')
      expect(sent.map(({ url }) => url)).deep.equals([
        'https://model.example.test/v1/messages/count_tokens',
        'https://model.example.test/v1/messages'
      ])
      expect(Object.keys(sent[0].body).sort()).deep.equals([
        'messages',
        'model',
        'system'
      ])
      for (const { body } of sent)
        expect(
          JSON.parse((body.messages as Array<{ content: string }>)[0].content)
        ).deep.equals(JSON.parse(JSON.stringify(long)))
    })

    it('fails one that does not fit, sending no message and cutting nothing', async function () {
      const { outcome, sent, lines } = await attempt(
        [Response.json({ input_tokens: room - 999 })],
        { input: long }
      )
      expect(outcome).deep.equals(
        failure('game', 'the input is over the context limit')
      )
      expect(sent).lengthOf(1)
      expect(lines[0]).contains('over the context limit')
    })

    it('tells a failed count from a game too long', async function () {
      const counted = async (response: Response): Promise<RecapOutcome> =>
        (await attempt([response], { input: long })).outcome
      expect(
        await counted(
          new Response('', { status: 429, headers: { 'retry-after': '3' } })
        )
      ).deep.equals({ kind: 'busy', status: 429, retryAfterMs: 3000 })
      expect(await counted(new Response('', { status: 401 }))).deep.equals(
        failure('outside', 'HTTP 401')
      )
      expect(await counted(Response.json({}))).deep.equals(
        failure('outside', 'no token count')
      )
    })
  })

  it('logs each attempt with nothing of the input, the text or a name', async function () {
    const { lines } = await attempt([answer()])
    expect(lines).deep.equals([
      `recap ${JSON.stringify({
        gameId: 'gam_demo',
        attempt: 2,
        outcome: 'written',
        status: 200,
        stopReason: 'end_turn',
        tokensIn: 9000,
        tokensOut: 800,
        ms: 0
      })}`
    ])
    const refused = await attempt([
      saying({ ...written, headline: '**Juan S Leads the Hawks**' })
    ])
    expect(refused.lines[0]).contains('"cause":"game"')
    for (const line of [...lines, ...refused.lines])
      expect(line).not.match(/Juan|Hawks|Pines|placeholder-key/)
  })

  it('logs to the console, over the global fetch, unless given others', async function () {
    const { log } = console
    const lines: unknown[] = []
    console.log = line => lines.push(line)
    try {
      await recapWriter(null)({
        gameId: 'gam_demo',
        attempt: 1,
        input,
        model: 'claude-demo-1'
      })
    } finally {
      console.log = log
    }
    expect(lines).lengthOf(1)
    expect(lines[0]).contains('"reason":"no key"')
  })
})

describe('recap prompt', function () {
  it('asks for no gendered pronoun and uses none itself', function () {
    const [before, after] = RECAP_PROMPT.split(
      'never write he, she, him, her, his or hers of anyone'
    )
    expect(`${before}${after}`).not.match(/\b(?:he|she|him|her|his|hers)\b/i)
    expect(RECAP_PROMPT).contains('never more than 300')
  })

  it('names softball for a softball game, and differs from Baseball’s in that word alone', function () {
    expect(recapPrompt(false)).equals(RECAP_PROMPT)
    const softball = recapPrompt(true)
    expect(softball).contains('one finished youth softball game')
    expect(softball).not.match(/baseball/i)
    expect(softball.replace('softball', 'baseball')).equals(RECAP_PROMPT)
  })
})
