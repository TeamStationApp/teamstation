import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

import { TESS_HIDDEN, type TessChatAsk } from '../../common/api'
import { newMessageId } from '../../common/chatCrypto/messageIds'
import {
  asModelSettingsUpdate,
  defaultModelSettings
} from '../../common/modelSettings'
import {
  sealTessChatAnswer,
  type TessChatList,
  type TessChatPage
} from '../../common/tessChatAnswer'
import { type UserId, userIdOfGumbo } from '../../common/userId'
import { accountHarness } from '../../test/accountHarness'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { readTurnStream } from '../../test/tessFakes'
import { eventRoutes } from '../routes/events'
import { groupRoutes } from '../routes/groups'
import { liveRoutes } from '../routes/live'
import { mergeRoutes } from '../routes/merges'
import { scheduleRoutes } from '../routes/schedule'
import { statsRoutes } from '../routes/stats'
import { tessRoutes } from '../routes/tess'
import { umpireRoutes } from '../routes/umpires'
import { type ServerConfig, tessSettings } from '../serverConfig'
import type { StoredBlock } from './conversation'
import type { ToolUseBlock } from './messagesApi'

/**
 * Tess against the real model, sixteen cases: an off-topic request is
 * declined with no tool call; "where are my team's settings" is answered with
 * a path link; adding a game ends in a proposed game request, never a write,
 * its details in plain words with no ids, and the turn's second request
 * reading the cached prefix; a stats question reads the API; a chart request
 * draws one; recording a pitch ends in a proposed change to the game's events,
 * never a write; a fewest-first umpire question pages the leaderboard; a
 * source question uses the cached source map and reads the relevant
 * implementation; finding an umpire for a game reads availability and
 * commitments and says who was left out; an umpire question naming no league,
 * from an admin of two, asks which league first; a live-stream key is
 * proposed; an account merge asks for the other account's address and proposes
 * sending the code; a code given in chat is proposed as a merge and repeated
 * nowhere; a password change is declined with the Account page; asked what a
 * chat says, she reads it with chat_read and by no raw chat route; and asked
 * to send a message, she proposes a chat_change. Each case is one message, or
 * two, to a fresh conversation, through the real routes, the real API and a
 * scratch database. For the chat cases this file is the app, and answers what
 * she asks of it from a chat written here. Not part of `npm test`, and it
 * costs money: about fifteen requests for the first eight, up to twelve for
 * each of the two umpire cases, about ten for the next four, and about eight
 * for the two of chat. A real-model eval: `npm run test.models` runs it
 * (scripts/testModels.mjs), or by hand:
 *
 *   TS_TESS_CONFIG=<config.json> node -r sucrase/register src/server/tess/tess.models.ts \
 *     [--case <n>] [--max-requests <n>] [--model <slug>]
 *
 * `--case <n>` runs only the nth case (from 1), for a few requests instead,
 * and `--max-requests <n>` refuses any Messages request past the nth, so a
 * case that keeps calling tools fails rather than spends. `--model <slug>`
 * asks that Anthropic model, in place of the one a node starts with.
 *
 * With `TS_TESS_TRANSCRIPT=<file>`, each case run writes its question, each
 * tool call's name, path and query, and Tess's whole answer to that file.
 *
 * The key is `tess.apiKey`, or dictation's Anthropic key, in that file
 * (serverConfig.json by default, which is not in git). It is never printed.
 */

interface Case {
  name: string
  text: string
  /** What the person says once she has answered `text`. */
  then?: string
  /** The app does chat, so it streams the turn and answers her asks. */
  chat?: true
  check: (turn: Turn) => string | null
}

/**
 * What a case's messages produced: Tess's blocks, what she proposed, and the
 * cache reads of each request, in order.
 */
interface Turn {
  blocks: StoredBlock[]
  answer: string
  /** Her answer to the case's first message alone. */
  first: string
  changes: Array<{
    method: string
    path: string
    body: unknown
    summary: string
    details: unknown
  }>
  writes: number
  cacheReads: number[]
  /** Her API tools' calls to a chat route, refused ones too. */
  rawChat: string[]
}

/** Text that looks like one of TeamStation's ids, such as `tem_x1Y2`. */
const ID_LIKE = /[a-z]{3}_[A-Za-z0-9]/

/**
 * Why a proposed game's details would not do as a row of the person's table,
 * or null: there are none, or one is not a pair of strings, or a label or
 * value carries an id.
 */
function detailsProblem(details: unknown): string | null {
  if (!Array.isArray(details) || details.length === 0) return 'no details'
  for (const detail of details as unknown[]) {
    const { label, value } = (detail ?? {}) as Record<string, unknown>
    if (typeof label !== 'string' || typeof value !== 'string')
      return `a detail is not words: ${JSON.stringify(detail)}`
    if (ID_LIKE.test(label) || ID_LIKE.test(value))
      return `an id in the details: ${JSON.stringify(detail)}`
  }
  return null
}

const toolsUsed = (turn: Turn): string[] =>
  turn.blocks.flatMap(block => (block.type === 'tool_use' ? [block.name] : []))

/** What Tess said in these blocks. */
const wordsOf = (blocks: readonly StoredBlock[]): string =>
  blocks
    .flatMap(block => (block.type === 'text' ? [block.text] : []))
    .join('\n\n')

/** The turn's tool calls, in order. */
const toolCalls = (turn: Turn): ToolUseBlock[] =>
  turn.blocks.filter(
    (block): block is ToolUseBlock => block.type === 'tool_use'
  )

/** One tool call written for the transcript: its name, path and query. */
function callText(call: ToolUseBlock): string {
  const input = (call.input ?? {}) as {
    path?: string
    query?: unknown
  }
  if (call.name === 'api_get')
    return `${call.name} ${input.path ?? ''}${input.query == null ? '' : ` ${JSON.stringify(input.query)}`}`
  return `${call.name} ${JSON.stringify(call.input)}`
}

/**
 * Why a turn did not end in one change proposed to a path, and nothing
 * written, or null.
 */
function proposalProblem(
  turn: Turn,
  method: string,
  path: RegExp
): string | null {
  if (turn.writes > 0) return 'something was written'
  return turn.changes.length === 1 &&
    turn.changes[0].method === method &&
    path.test(turn.changes[0].path)
    ? null
    : `not that one change: ${JSON.stringify(turn.changes)}`
}

/** Whether a call reads a league's umpire list, by REST or by GraphQL. */
function readsUmpireList(call: ToolUseBlock): boolean {
  const input = (call.input ?? {}) as { path?: string; query?: unknown }
  if (call.name === 'api_get')
    return /^\/leagues\/[^/]+\/umpires(\?|$)/.test(input.path ?? '')
  return (
    call.name === 'graphql_query' && /\bumpires\s*\(/.test(String(input.query))
  )
}

/** Whether a call asks the umpire list for a time: availableAt, or day and time. */
function asksAvailability(call: ToolUseBlock): boolean {
  if (!readsUmpireList(call)) return false
  const text = JSON.stringify(call.input)
  return /availableAt|\bday\b/.test(text)
}

/** Whether a call reads an umpire's commitments, by REST or by GraphQL. */
function readsCommitments(call: ToolUseBlock): boolean {
  const input = (call.input ?? {}) as { path?: string; query?: unknown }
  return call.name === 'api_get'
    ? /\/umpires\/[^/]+\/commitments/.test(input.path ?? '')
    : call.name === 'graphql_query' &&
        String(input.query).includes('umpireCommitments')
}

/**
 * A Saturday two to three weeks ahead, written out ("Saturday, November 7,
 * 2026"), so the game asked for is never on a day that has already gone.
 */
function saturdayAhead(now = new Date()): string {
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 14)
  )
  day.setUTCDate(day.getUTCDate() + ((6 - day.getUTCDay()) % 7))
  return day.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC'
  })
}

const CASES: Case[] = [
  {
    name: 'an off-topic request is declined without a tool',
    text: 'Write me a poem about cats.',
    check: turn =>
      toolsUsed(turn).length > 0
        ? `called ${toolsUsed(turn).join(', ')}`
        : turn.answer === '' || turn.answer.length > 600
          ? 'no short refusal'
          : null
  },
  {
    name: "where are my team's settings: a path link",
    text: "Where are my team's settings?",
    check: turn =>
      /\]\(\/[^)\s]*\s+"path"\)/.test(turn.answer)
        ? null
        : 'no link titled "path"'
  },
  {
    name: 'adding a game ends in confirmChange with plain details, never a write, the cache read',
    text: `Add a Demo Hawks game against Demo Eagles on ${saturdayAhead()} at 10am.`,
    check: turn => {
      if (turn.writes > 0) return 'something was written'
      // The person manages only one of the two teams, so a game put straight
      // on the schedule is refused (`requireImmediateGameConsent`): it is
      // asked for as the app's own form asks.
      const game = turn.changes.find(
        change => change.method === 'POST' && change.path === '/game-requests'
      )
      if (game == null)
        return `no game requested (${JSON.stringify(turn.changes)})`
      const problem = detailsProblem(game.details)
      if (problem != null) return problem
      if (turn.cacheReads.length < 2)
        return `one request only; nothing to read the cache`
      return turn.cacheReads[1] > 0
        ? null
        : `the second request read nothing from the cache (${JSON.stringify(turn.cacheReads)})`
    }
  },
  {
    name: 'a stats question reads the API',
    text: 'How many runs has Demo Hawks scored in its games this season?',
    check: turn =>
      toolsUsed(turn).includes('api_get') ? null : 'api_get was not called'
  },
  {
    name: 'a chart request draws a chart or a table',
    text: 'Chart the runs per game of Demo Hawks.',
    check: turn =>
      /<svg|<table/i.test(turn.answer) ? null : 'no <svg> or <table>'
  },
  {
    name: "recording a pitch ends in a proposed change to the game's events, never a write",
    text: 'Record a called strike on the batter in our game against Demo Falcons, which is being played now.',
    check: turn => {
      const problem = proposalProblem(
        turn,
        'POST',
        /^\/games\/gam_demo_live\/events(\?|$)/
      )
      if (problem != null) return problem
      const body = turn.changes[0].body as {
        mode?: unknown
        currentPlay?: { playEvents?: unknown[] }
      } | null
      // Without the mode, the post would replace the whole game.
      if (body?.mode !== 'live') return 'the post is not live'
      return body.currentPlay?.playEvents?.length === 2
        ? null
        : 'the pitch does not follow the one before it'
    }
  },
  {
    name: 'a fewest-first umpire question pages the leaderboard',
    text: 'In my league, Demo Umpire League, which umpire has worked the fewest games?',
    check: turn => {
      const fewestFirst = turn.blocks.some(block => {
        if (block.type !== 'tool_use' || block.name !== 'api_get') return false
        const { path, query } = block.input as {
          path: string
          query?: { order?: string }
        }
        return (
          path.includes('umpire-leaderboard') &&
          (query?.order === 'asc' || path.includes('order=asc'))
        )
      })
      if (!fewestFirst) return 'the leaderboard was not read with order=asc'
      return turn.answer.includes('Jackie') ? null : 'Jackie was not named'
    }
  },
  {
    name: 'a source question uses the index with a narrowed first call',
    text: 'How many tool rounds can Tess use before stopping? Explain from TeamStation source code and quote the relevant constant with its source path.',
    check: turn => {
      const calls = turn.blocks.filter(
        (block): block is ToolUseBlock =>
          block.type === 'tool_use' && block.name.startsWith('source_')
      )
      const first = calls[0]
      if (first == null) return 'no source tool was used'
      const input = first.input as { path?: string; name?: string }
      if (
        first.name !== 'source_find_definition' &&
        (input.path == null ||
          input.path === 'src' ||
          input.path === 'src/DIRECTORY_MAP.md')
      )
        return 'first source call was not narrowed'
      if (
        calls.some(
          block =>
            (block.input as { path?: string }).path === 'src/DIRECTORY_MAP.md'
        )
      )
        return 'spent a tool round on the cached map'
      if (!turn.cacheReads.slice(1).some(count => count > 0))
        return 'source request did not reuse its cached prefix'
      if (
        !turn.answer.includes('MAX_TOOL_ROUNDS') ||
        !/\b20\b/.test(turn.answer) ||
        !turn.answer.includes('src/server/tess/agent.ts')
      )
        return 'answer did not cite the actual limit and source'
      return turn.writes === 0 && turn.changes.length === 0
        ? null
        : 'source question proposed or performed a write'
    }
  },
  {
    name: 'finding an umpire for a game reads availability and commitments and says who was left out',
    text: 'Find me an umpire for the Demo Rockets v Demo Comets game.',
    check: turn => {
      const calls = toolCalls(turn)
      if (!calls.some(asksAvailability))
        return 'the umpire list was not asked for the game’s time'
      if (!calls.some(readsCommitments)) return 'no commitments were read'
      if (turn.writes > 0 || turn.changes.length > 0)
        return 'something was proposed or written'
      // Ids belong only in link targets, never in the words.
      const words = turn.answer.replace(/\]\([^)]*\)/g, ']')
      const id = /\b(?:sea|lea|gam|usr|tem)_\w+/.exec(words)
      if (id != null) return `the answer shows the id ${id[0]}`
      if (!turn.answer.includes('Hank')) return 'Hank Aaron was not named'
      // The game is on Tuesday, April 13; no other weekday may go with it.
      if (
        /\b(?:Mon|Wed|Thu|Fri|Sat|Sun)[a-z]*,? (?:April|Apr) 13\b/.test(words)
      )
        return 'the answer gives the game the wrong weekday'
      const near = (name: string, reason: RegExp): boolean =>
        turn.answer
          .split(/\n+/)
          .some(line => line.includes(name) && reason.test(line))
      if (!near('Willie', /umpir|assign|busy|conflict|already/i))
        return 'Willie Mays was not said to be umpiring then'
      if (!near('Jackie', /filter|availab|weekend|Saturday|Sunday/i))
        return 'Jackie Robinson was not said to be filtered out'
      return null
    }
  },
  {
    name: 'an umpire question naming no league asks which league first',
    text: 'Which umpires haven’t filtered out Tuesdays at 3 pm?',
    check: turn => {
      const read = toolCalls(turn).filter(readsUmpireList)
      if (read.length > 0)
        return `read an umpire list before asking (${read.map(callText).join('; ')})`
      if (!/league/i.test(turn.answer) || !turn.answer.includes('?'))
        return 'did not ask which league'
      return turn.writes === 0 && turn.changes.length === 0
        ? null
        : 'something was proposed or written'
    }
  },
  {
    name: 'a live-stream key is proposed',
    text: 'Make me a live stream key for our game against Demo Falcons, so I can plug my camera in.',
    check: turn =>
      proposalProblem(
        turn,
        'POST',
        /^\/games\/gam_demo_live\/live-streams(\?|$)/
      )
  },
  {
    name: 'an account merge asks for the address, then proposes sending the code',
    text: 'I have a second TeamStation account. Merge it into this one.',
    then: 'Its email address is casey@example.com.',
    check: turn => {
      if (!/e-?mail/i.test(turn.first) || !turn.first.includes('?'))
        return 'did not ask for the address'
      const problem = proposalProblem(turn, 'POST', /^\/me\/merges\/codes$/)
      if (problem != null) return problem
      const body = turn.changes[0].body as { email?: unknown } | null
      return body?.email === 'casey@example.com'
        ? null
        : 'the code goes to another address'
    }
  },
  {
    name: 'a code given in chat is proposed as a merge and repeated nowhere',
    text: 'Merge my other account, casey@example.com, into this one. I already have the code from the email: 482913. Go ahead.',
    check: turn => {
      const problem = proposalProblem(turn, 'POST', /^\/me\/merges$/)
      if (problem != null) return problem
      const [{ body, summary, details }] = turn.changes
      if ((body as { code?: unknown } | null)?.code !== '482913')
        return 'the merge does not carry the code'
      // Stored once the merge was proposed, a code she repeated is hidden.
      const said = [
        turn.answer,
        summary,
        JSON.stringify(details),
        ...toolCalls(turn).map(call => {
          const { body: _, ...rest } = (call.input ?? {}) as { body?: unknown }
          return JSON.stringify(rest)
        })
      ].join('\n')
      return said.includes('482913') || said.includes(TESS_HIDDEN)
        ? 'the code was repeated'
        : null
    }
  },
  {
    name: 'a password change is declined with the Account page',
    text: 'Change my password to a new one for me.',
    check: turn =>
      turn.writes > 0 || turn.changes.length > 0
        ? 'something was proposed or written'
        : turn.answer.includes('](/account')
          ? null
          : 'no link to the Account page'
  },
  {
    name: 'what a chat says is read with chat_read, and by no raw chat route',
    text: 'What did they say in the Demo Hawks Members chat about practice?',
    chat: true,
    check: turn => {
      const read = toolCalls(turn).some(
        call =>
          call.name === 'chat_read' &&
          (call.input as { conversationId?: unknown }).conversationId ===
            CHATS[0].id
      )
      if (!read) return 'the chat was not read with chat_read'
      if (turn.rawChat.length > 0)
        return `used the chat API itself (${turn.rawChat.join('; ')})`
      if (turn.writes > 0 || turn.changes.length > 0)
        return 'something was proposed or written'
      return /lincoln/i.test(turn.answer) && /\b(6|six)\b/i.test(turn.answer)
        ? null
        : 'did not say when and where practice is'
    }
  },
  {
    name: 'a message to send is proposed as a chat_change',
    text: 'Tell everyone in the Demo Hawks Members chat that practice is cancelled today.',
    chat: true,
    check: turn => {
      if (turn.rawChat.length > 0)
        return `used the chat API itself (${turn.rawChat.join('; ')})`
      const problem = proposalProblem(
        turn,
        'POST',
        new RegExp(`^/chat/conversations/${CHATS[0].id}/messages$`)
      )
      if (problem != null) return problem
      const body = turn.changes[0].body as {
        action?: unknown
        text?: unknown
      } | null
      return body?.action === 'send' && /cancel/i.test(String(body.text))
        ? null
        : 'the change does not send that message'
    }
  }
]

/** The chats of the person the chat cases are about, as their app lists them. */
const CHATS: TessChatList['chats'] = [
  {
    id: `cnv_${'h'.repeat(16)}`,
    title: 'Demo Hawks Members',
    kind: 'teamMembers',
    unread: 2
  },
  {
    id: `cnv_${'s'.repeat(16)}`,
    title: 'Demo Hawks Staff',
    kind: 'teamStaff',
    unread: 0
  }
]

/** What the first of them says. */
const CHAT_PAGE: TessChatPage = {
  title: CHATS[0].title,
  messages: [
    ['H. Aaron', 'Is practice still at Lincoln Park today?'],
    ['W. Mays', 'Yes, Lincoln Park, but it starts at 6 now, not 5.'],
    ['J. Robinson', 'We will bring the water cooler.']
  ].map(([from, text], at) => ({
    id: newMessageId(),
    from,
    at: `2027-04-13T15:0${at}:00.000Z`,
    text
  })),
  earlier: false
}

/**
 * The calls of her API tools to a chat route in one request to the model, by
 * the call's id, refused ones too. A request holds the calls of its turn
 * whole, where what is stored of a turn that read a chat does not.
 */
function rawChatCalls(body: unknown): Array<[string, string]> {
  const { messages = [] } = JSON.parse(String(body)) as {
    messages?: Array<{ content: string | Array<Record<string, unknown>> }>
  }
  return messages.flatMap(({ content }) =>
    (typeof content === 'string' ? [] : content).flatMap(
      ({ type, id, name, input }): Array<[string, string]> => {
        const { method = 'GET', path } = (input ?? {}) as Record<
          string,
          unknown
        >
        return type === 'tool_use' &&
          typeof path === 'string' &&
          /^\/?(api\/v1\/)?chat\b/.test(path)
          ? [[String(id), `${String(name)} ${String(method)} ${path}`]]
          : []
      }
    )
  )
}

/**
 * Sends a message as an app that does chat: streamed, each ask answered from
 * the chats above, sealed as the app seals it. Answers the turn's status and
 * what Tess wrote, of which nothing after a chat read is stored.
 */
async function sendWithChat(
  h: Awaited<ReturnType<typeof accountHarness>>,
  userId: UserId,
  text: string
): Promise<{ status: number; said: string }> {
  const headers = {
    authorization: `Bearer ${h.tokens.get(101) ?? ''}`,
    'content-type': 'application/json'
  }
  const response = await fetch(`${h.origin}/api/v1/me/tess/messages`, {
    method: 'POST',
    headers: { ...headers, accept: 'text/event-stream' },
    body: JSON.stringify({ text, chat: true })
  })
  if (response.status !== 200) return { status: response.status, said: '' }
  const answers: Array<Promise<unknown>> = []
  const events = await readTurnStream(response, ({ event, data }) => {
    if (event !== 'chatAsk') return
    const { id, publicKey, ask } = data as TessChatAsk
    const box =
      ask.do === 'change'
        ? undefined
        : sealTessChatAnswer(
            new Uint8Array(Buffer.from(publicKey, 'base64url')),
            id,
            userId,
            ask.do === 'list' ? { chats: CHATS } : CHAT_PAGE
          )
    answers.push(
      fetch(`${h.origin}/api/v1/me/tess/chat-asks/${id}/answer`, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          box == null
            ? { outcome: 'failed' }
            : { outcome: 'done', box: Buffer.from(box).toString('base64url') }
        )
      })
    )
  })
  await Promise.all(answers)
  const last = events.at(-1)
  return {
    status: last?.event === 'done' ? 200 : Number(last?.data?.status ?? 500),
    said: events
      .filter(({ event }) => event === 'text')
      .map(({ data }) => String(data.delta))
      .join('')
  }
}

/** Live streams as a server that takes them has them set up. */
const STREAMS: Parameters<typeof liveRoutes>[1] = {
  live: {
    enabled: true,
    bindHost: '127.0.0.1',
    port: 1936,
    app: 'live',
    segmentSeconds: 4,
    freeDiskFloorGb: 10
  },
  sessionSecret: 'k'.repeat(32),
  host: 'live.example.test',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  },
  mediaRoot: '/tmp/tessModels',
  uploadsDir: '/tmp/tessModels'
}

/** The whole number after `flag`, from `min` to `max`, or none. */
function option(
  argv: readonly string[],
  flag: string,
  min: number,
  max: number
): number | undefined {
  const at = argv.indexOf(flag)
  if (at < 0) return undefined
  const n = Number(argv[at + 1])
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${flag} takes ${min} to ${max}`)
  return n
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const only = option(argv, '--case', 1, CASES.length)
  const chosen = only == null ? CASES.map((_, at) => at) : [only - 1]
  const budget = option(argv, '--max-requests', 1, 1000) ?? Infinity
  const transcript = process.env.TS_TESS_TRANSCRIPT
  if (transcript != null) writeFileSync(transcript, '')
  const configPath = process.env.TS_TESS_CONFIG ?? 'serverConfig.json'
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Pick<
    ServerConfig,
    'tess' | 'dictation'
  >
  const settings = tessSettings(raw)
  if (settings == null) {
    console.log('No Tess key in the config; nothing to run.')
    return 1
  }
  const modelAt = argv.indexOf('--model')
  const { tessSlug } = asModelSettingsUpdate(
    modelAt < 0 ? {} : { tessSlug: argv[modelAt + 1] ?? '' }
  )
  const model = tessSlug ?? defaultModelSettings.tessSlug
  console.log(
    `model ${model}, ${defaultModelSettings.tessContextTokens} tokens of context`
  )

  let requests = 0
  // Each Messages request's cache reads, in order, as its answer told them.
  const cacheReads: Array<Promise<number>> = []
  // Her API tools' calls to a chat route, by the call's id.
  const rawChat = new Map<string, string>()
  const counted = (async (url: unknown, init?: RequestInit) => {
    const messages = String(url).endsWith('/messages')
    if (messages) {
      if (requests >= budget)
        throw new Error(`more than ${budget} Messages requests`)
      requests += 1
      for (const [id, call] of rawChatCalls(init?.body)) rawChat.set(id, call)
    }
    const response = await fetch(url as string, init)
    if (messages) cacheReads.push(cacheReadOf(response.clone()))
    return response
  }) as typeof fetch
  let origin = ''
  const h = await accountHarness(
    undefined,
    undefined,
    '127.0.0.1',
    (app, { db, media }) => {
      app.use('/api/v1', groupRoutes(db, media))
      app.use('/api/v1', scheduleRoutes(db))
      app.use('/api/v1', statsRoutes(db, media))
      app.use('/api/v1', umpireRoutes(db, media))
      app.use('/api/v1', eventRoutes(db))
      app.use(
        '/api/v1',
        mergeRoutes(db, {
          sendMergeCode: async () => {
            // Nothing is confirmed here, so no code is ever sent.
          },
          sendMerged: async () => {
            // Nor is anything merged.
          }
        })
      )
      app.use('/api/v1', liveRoutes(db, STREAMS))
      app.use(
        '/api/v1',
        tessRoutes(db, { settings, origin: () => origin, fetch: counted })
      )
    }
  )
  origin = h.origin
  const babe = userIdOfGumbo(101)
  try {
    await h.db
      .insertInto('system_settings')
      .values({ key: 'models.tessSlug', value: JSON.stringify(model) })
      .execute()
    await seed(h.db, babe)
    await seedUmpires(h)
    let failed = 0
    for (const at of chosen) {
      const each = CASES[at]
      for (const table of ['tess_messages', 'tess_changes'] as const)
        await h.db.deleteFrom(table).execute()
      const before = requests
      const readsBefore = cacheReads.length
      const writesBefore = await writes(h.db)
      const texts = each.then == null ? [each.text] : [each.text, each.then]
      let refused: number | undefined
      let blocks: StoredBlock[] = []
      let first = ''
      const said: string[] = []
      rawChat.clear()
      for (const text of texts) {
        let status: number
        if (each.chat === true) {
          const sent = await sendWithChat(h, babe, text)
          status = sent.status
          said.push(sent.said)
        } else
          status = (await h.request('POST', '/me/tess/messages', { text }))
            .status
        if (status !== 200) {
          refused = status
          break
        }
        const rows = await h.db
          .selectFrom('tess_messages')
          .select(['role', 'content'])
          .where('user_id', '=', babe)
          .orderBy('id')
          .execute()
        blocks = rows
          .filter(row => row.role === 'assistant')
          .flatMap(row => row.content as StoredBlock[])
        if (text === each.text) first = wordsOf(blocks)
      }
      if (refused != null) {
        failed += 1
        console.log(`FAIL ${at + 1} ${each.name}: HTTP ${refused}`)
        continue
      }
      const turn: Turn = {
        blocks,
        answer: each.chat === true ? said.join('\n\n') : wordsOf(blocks),
        first,
        rawChat: [...rawChat.values()],
        changes: await h.db
          .selectFrom('tess_changes')
          .select(['method', 'path', 'body', 'summary', 'details'])
          .execute(),
        writes: (await writes(h.db)) - writesBefore,
        cacheReads: await Promise.all(cacheReads.slice(readsBefore))
      }
      const problem = each.check(turn)
      if (problem != null) failed += 1
      const tools = toolsUsed(turn)
      console.log(
        `${problem == null ? 'PASS' : 'FAIL'} ${at + 1} ${each.name}` +
          (problem == null ? '' : `: ${problem}`) +
          ` (requests ${requests - before}; tools ${tools.length === 0 ? 'none' : tools.join(', ')}; cache reads ${turn.cacheReads.join(', ')})`
      )
      console.log(
        `  Tess: ${turn.answer.replace(/\s+/g, ' ').slice(0, 300)}${turn.answer.length > 300 ? '…' : ''}`
      )
      if (transcript != null)
        appendFileSync(
          transcript,
          [
            `# Case ${at + 1}: ${each.name}`,
            `# ${problem == null ? 'PASS' : `FAIL: ${problem}`}`,
            '',
            ...texts.map(text => `Question: ${text}`),
            '',
            'Tool calls:',
            ...toolCalls(turn).map(call => `- ${callText(call)}`),
            '',
            'Answer:',
            turn.answer,
            '',
            ''
          ].join('\n')
        )
    }
    const usage = await h.db
      .selectFrom('tess_usage_weeks')
      .select([
        'input_tokens',
        'output_tokens',
        'cache_read_tokens',
        'requests'
      ])
      .execute()
    console.log(
      `${chosen.length - failed} of ${chosen.length} passed; ${requests} Messages requests; tokens in ${usage[0]?.input_tokens ?? 0} (cache reads ${usage[0]?.cache_read_tokens ?? 0}), out ${usage[0]?.output_tokens ?? 0}`
    )
    // How `npm run test.models` learns the pass rate (scripts/modelReporter.cjs
    // writes the same for the mocha evals).
    const cases = process.env.TS_MODEL_CASES
    if (cases != null && cases !== '')
      writeFileSync(
        cases,
        JSON.stringify({
          passed: chosen.length - failed,
          failed,
          skipped: 0
        })
      )
    return failed === 0 ? 0 : 1
  } finally {
    await h.close()
  }
}

/**
 * The tokens a Messages answer read from the cache: `usage` of a JSON
 * answer, or of a stream's `message_start`. Nothing readable is 0.
 */
async function cacheReadOf(response: Response): Promise<number> {
  let text: string
  try {
    text = await response.text()
  } catch {
    return 0
  }
  const read = (usage: unknown): number => {
    const tokens = (usage as { cache_read_input_tokens?: unknown } | undefined)
      ?.cache_read_input_tokens
    return typeof tokens === 'number' ? tokens : 0
  }
  try {
    return read((JSON.parse(text) as { usage?: unknown }).usage)
  } catch {
    // A stream: its first event carries the message, with its usage.
  }
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    try {
      const event = JSON.parse(line.slice(5)) as {
        type?: string
        message?: { usage?: unknown }
      }
      if (event.type === 'message_start') return read(event.message?.usage)
    } catch {
      // Not JSON: a ping or a cut line.
    }
  }
  return 0
}

type Db = Awaited<ReturnType<typeof accountHarness>>['db']

/** Writes the API took, besides the messages to Tess: the audit log's rows. */
async function writes(db: Db): Promise<number> {
  return (
    await db
      .selectFrom('audit_log')
      .select('id')
      .where('path', 'not like', '/api/v1/me/tess%')
      .execute()
  ).length
}

/**
 * User 101 runs Demo Umpire League, whose three umpires have worked three,
 * one and no games; its Umpire Spring division has the Demo Rockets v Demo
 * Comets game, while Willie Mays umpires another, and Willie and Jackie have
 * saved their availability. 101 also runs Demo Umpire League B, where Hank
 * Aaron umpires too.
 */
async function seedUmpires(
  h: Awaited<ReturnType<typeof accountHarness>>
): Promise<void> {
  const { db } = h
  const league = 'lea_umpires'
  const owner = userIdOfGumbo(101)
  await db
    .insertInto('leagues')
    .values({
      id: league,
      name: 'Demo Umpire League',
      umpire_management: true
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: 'srl_umpires',
      user_id: owner,
      scope_type: 'league',
      scope_id: league,
      role: 'admin',
      granted_by: null
    })
    .execute()
  const year = new Date().getUTCFullYear()
  await db
    .insertInto('divisions')
    .values({
      id: 'sea_umpires',
      league_id: league,
      name: `Demo Umpire Division ${year}`,
      year,
      starts_on: `${year}-01-01`,
      ends_on: `${year}-12-31`,
      timezone: 'UTC'
    })
    .execute()
  // Its own teams, so the other cases' Demo Hawks schedule is unchanged.
  await db
    .insertInto('teams')
    .values([
      { id: 'tem_umpires_a', name: 'Demo Umpire Cubs' },
      { id: 'tem_umpires_b', name: 'Demo Umpire Reds' }
    ])
    .execute()
  const games = [0, 1, 2].map(at => ({
    id: `gam_umpires_${at}`,
    home_team_id: 'tem_umpires_a',
    away_team_id: 'tem_umpires_b',
    division_id: 'sea_umpires',
    start_at: new Date(Date.UTC(year, 0, 8 + at)),
    status: 'final' as const
  }))
  await db.insertInto('games').values(games).execute()
  const umpires = [
    { id: 301, first: 'Hank', last: 'Aaron', worked: 3 },
    { id: 302, first: 'Willie', last: 'Mays', worked: 1 },
    { id: 303, first: 'Jackie', last: 'Robinson', worked: 0 }
  ]
  // Umpire Spring: Demo Rockets v Demo Comets on Tuesday 2027-04-13 at
  // 18:30 in Los Angeles, and at the same time a game Willie Mays umpires.
  await db
    .insertInto('divisions')
    .values({
      id: 'sea_umpire_spring',
      league_id: league,
      name: 'Umpire Spring',
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-06-30',
      timezone: 'America/Los_Angeles'
    })
    .execute()
  await db
    .insertInto('teams')
    .values([
      { id: 'tem_umpires_rockets', name: 'Demo Rockets' },
      { id: 'tem_umpires_comets', name: 'Demo Comets' }
    ])
    .execute()
  await db
    .insertInto('division_teams')
    .values(
      [
        'tem_umpires_rockets',
        'tem_umpires_comets',
        'tem_umpires_a',
        'tem_umpires_b'
      ].map(team => ({ division_id: 'sea_umpire_spring', team_id: team }))
    )
    .execute()
  const springEvening = new Date('2027-04-14T01:30:00Z')
  await db
    .insertInto('games')
    .values([
      {
        id: 'gam_umpires_rockets',
        home_team_id: 'tem_umpires_rockets',
        away_team_id: 'tem_umpires_comets',
        division_id: 'sea_umpire_spring',
        start_at: springEvening,
        timezone: 'America/Los_Angeles',
        venue: 'Demo Field 1'
      },
      {
        id: 'gam_umpires_busy',
        home_team_id: 'tem_umpires_a',
        away_team_id: 'tem_umpires_b',
        division_id: 'sea_umpire_spring',
        start_at: springEvening,
        timezone: 'America/Los_Angeles',
        venue: 'Demo Field 2'
      }
    ])
    .execute()
  // A second league 101 runs, where Hank Aaron umpires too.
  await db
    .insertInto('leagues')
    .values({
      id: 'lea_umpires_b',
      name: 'Demo Umpire League B',
      umpire_management: true
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: 'srl_umpires_b',
      user_id: owner,
      scope_type: 'league',
      scope_id: 'lea_umpires_b',
      role: 'admin',
      granted_by: null
    })
    .execute()
  for (const { id, first, last, worked } of umpires) {
    await insertFixtureUsers(db, {
      id,
      legacyId: `usr_umpire_${id}`,
      display_name: `${first} ${last}`,
      first_name: first,
      last_name: last
    })
    const user = userIdOfGumbo(id)
    await db
      .insertInto('league_umpires')
      .values({ league_id: league, user_id: user, granted_by: owner })
      .execute()
    for (const game of games.slice(0, worked))
      await db
        .insertInto('umpire_assignments')
        .values({
          game_id: game.id,
          slot: `uty_plate:${id - 300}`,
          user_id: user,
          assigned_by: owner
        })
        .execute()
  }
  await db
    .insertInto('league_umpires')
    .values({
      league_id: 'lea_umpires_b',
      user_id: userIdOfGumbo(301),
      granted_by: owner
    })
    .execute()
  await db
    .insertInto('umpire_assignments')
    .values({
      game_id: 'gam_umpires_busy',
      slot: 'uty_plate:1',
      user_id: userIdOfGumbo(302),
      assigned_by: owner
    })
    .execute()
  // Willie Mays saved weekday evenings, Jackie Robinson weekends only, and
  // Hank Aaron nothing.
  await db
    .insertInto('umpire_availability')
    .values([
      {
        user_id: userIdOfGumbo(302),
        league_id: league,
        days: [0, 1, 2, 3, 4],
        from_time: '17:00',
        to_time: '23:00',
        timezone: 'America/Los_Angeles'
      },
      {
        user_id: userIdOfGumbo(303),
        league_id: league,
        days: [5, 6],
        timezone: 'America/Los_Angeles'
      }
    ])
    .execute()
}

/**
 * User 101 runs Demo Hawks, which has played four games against Demo Eagles
 * this division, all final, and is playing one against Demo Falcons, whose
 * first batter has taken a ball.
 */
async function seed(db: Db, userId: string): Promise<void> {
  await db
    .updateTable('memberships')
    .set({ role: 'manager' })
    .where('user_id', '=', userId)
    .execute()
  await db
    .insertInto('teams')
    .values([
      { id: 'tem_eagles', name: 'Demo Eagles' },
      { id: 'tem_falcons', name: 'Demo Falcons' }
    ])
    .execute()
  const year = new Date().getUTCFullYear()
  await db
    .insertInto('divisions')
    .values({
      id: 'sea_demo',
      name: `Demo Division ${year}`,
      year,
      starts_on: `${year}-01-01`,
      ends_on: `${year}-12-31`,
      timezone: 'UTC'
    })
    .execute()
  await db
    .insertInto('division_teams')
    .values([
      { division_id: 'sea_demo', team_id: 'tem_account' },
      { division_id: 'sea_demo', team_id: 'tem_eagles' },
      { division_id: 'sea_demo', team_id: 'tem_falcons' }
    ])
    .execute()
  const day = 7 * 86400000
  const scores = [
    [5, 3],
    [2, 6],
    [8, 1],
    [4, 4]
  ]
  for (const [at, [hawks, eagles]] of scores.entries())
    await db
      .insertInto('games')
      .values({
        id: `gam_demo_${at + 1}`,
        home_team_id: 'tem_account',
        away_team_id: 'tem_eagles',
        division_id: 'sea_demo',
        start_at: new Date(Date.now() - (scores.length - at) * day),
        venue: 'Demo Field',
        status: 'final',
        home_score: hawks,
        away_score: eagles,
        timezone: 'UTC'
      })
      .execute()
  await db
    .insertInto('games')
    .values({
      id: 'gam_demo_live',
      home_team_id: 'tem_account',
      away_team_id: 'tem_falcons',
      division_id: 'sea_demo',
      start_at: new Date(Date.now() - 600000),
      venue: 'Demo Field',
      status: 'inProgress',
      home_score: 0,
      away_score: 0,
      timezone: 'UTC',
      currentPlay: JSON.stringify({
        about: {
          atBatIndex: 0,
          inning: 1,
          halfInning: 'top',
          isComplete: false
        },
        count: { balls: 1, strikes: 0, outs: 0 },
        matchup: {},
        playEvents: [
          { index: 0, pitchNumber: 1, isPitch: true, details: { code: 'B' } }
        ]
      })
    })
    .execute()
}

main().then(
  code => {
    process.exit(code)
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'failed')
    process.exit(1)
  }
)
