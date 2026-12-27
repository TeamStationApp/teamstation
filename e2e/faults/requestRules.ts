import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'

import { asErrorCode } from '../../src/common/errors'

/**
 * Request rules: the fault server's way to fail, empty, defer or hold one
 * person's requests of one kind in one conversation, a set number of times
 * or until cleared. A spec installs them over `PUT /__e2e/rules`
 * (`rulesRoute`); the proxy (`proxy.ts`) asks them about each request in a
 * class below, after its gates and before its delay.
 */

/** One kind of request a rule can name: a method and a path under the API. */
export interface RequestClassRow {
  name: string
  method: string
  /** The path without its query; its first group, when it has one, is the conversation. */
  path: RegExp
  /** A query parameter the request must carry to be of this class. */
  query?: string
  /** The wider class this one narrows: a rule for that class matches it too. */
  within?: string
  /** What `empty` answers; a class without it refuses `empty`. */
  empty?: unknown
  /** The actions a rule of this class may take; every action when absent. */
  actions?: readonly RuleAction[]
}

const MESSAGES = /^\/api\/v1\/chat\/conversations\/([^/]+)\/messages$/
const EPOCHS = /^\/api\/v1\/chat\/conversations\/([^/]+)\/epochs$/

/**
 * What the pages with a hero card, their settings and their sheets ask: each
 * request's class, its method and its path under `/api/v1`, where `:` is one
 * id or name, with the query parameter it must carry last. A class of
 * several requests has a row for each.
 */
const PAGES: Array<
  [name: string, method: string, path: string, query?: string]
> = [
  ['roles', 'GET', '/me/roles'],
  ['player-guardians', 'GET', '/teams/:/players/:/guardians'],
  ['player-guardians', 'POST', '/teams/:/players/:/guardians'],
  ['player-guardians', 'DELETE', '/teams/:/players/:/guardians/:'],
  ['event-replies', 'GET', '/events/:/info'],
  ['event-reply', 'PUT', '/events/:/rsvps/:'],
  ['sponsor-rows', 'GET', '/sponsor-rows'],
  ['player-highlights', 'GET', '/players/:/highlights'],
  ['player-stats', 'GET', '/players/:/stats'],
  ['player-save', 'PUT', '/teams/:/players/:/settings'],
  ['player-save', 'PUT', '/players/:/settings'],
  ['person-age', 'PUT', '/people/:/age'],
  ['person-page', 'GET', '/(?:teams|divisions|leagues)/:/people/:'],
  ['team-games', 'GET', '/teams/:/games'],
  ['standings', 'GET', '/divisions/:/standings'],
  ['division-teams', 'GET', '/divisions/:/teams'],
  ['division-stats', 'GET', '/divisions/:/stats'],
  // A member's games are events; everybody else's, the division's own list.
  ['division-games', 'GET', '/events', 'division'],
  ['division-games', 'GET', '/divisions/:/games'],
  ['level-people', 'GET', '/(?:divisions|leagues)/:/people'],
  ['group-search', 'GET', '/(?:teams|divisions|leagues)', 'query'],
  ['league-seasons', 'GET', '/seasons', 'league'],
  ['scope-invites', 'GET', '/invites'],
  ['follows', 'GET', '/me/follows'],
  ['follow', 'PUT', '/me/follows/:/:'],
  ['unfollow', 'DELETE', '/me/follows/:/:'],
  ['role-give', 'PUT', '/manage/:/:/people/:/roles/:'],
  ['group-save', 'PUT', '/groups/:/:'],
  ['group-people', 'GET', '/manage/:/:'],
  ['game-requests', 'GET', '/game-requests'],
  ['safesport-save', 'PUT', '/manage/league/:/safesport'],
  ['umpire-save', 'PUT', '/leagues/:/umpire-settings'],
  ['person-remove', 'DELETE', '/manage/:/:/people/:'],
  ['participation-end', 'DELETE', '/divisions/:/memberships/:'],
  ['parent-leave', 'PUT', '/parent-links'],
  ['parent-preview', 'POST', '/parent-previews'],
  ['relationship-request', 'POST', '/relationship-requests'],
  ['account', 'GET', '/me/account'],
  ['account-save', 'PUT', '/me/account/(?:name|photo|password|emails/primary)'],
  [
    'account-code',
    'POST',
    '/me/account/(?:password/reset|emails/(?:request|confirm))'
  ],
  ['account-delete', 'DELETE', '/me/account'],
  ['chat-blocks', 'GET', '/chat/blocks'],
  ['chat-unblock', 'DELETE', '/chat/blocks/:'],
  ['affiliations', 'GET', '/me/affiliations'],
  ['api-keys', 'GET', '/me/api-keys'],
  ['api-key-delete', 'DELETE', '/me/api-keys/:'],
  ['user-directory', 'GET', '/users', 'view'],
  ['user-administration', 'GET', '/users/:/administration'],
  ['node-logins', 'GET', '/node/logins'],
  ['node-sessions', 'GET', '/node/sessions']
]

/**
 * The request classes, narrower ones before the classes they narrow, so the
 * first row a request fits is its class. chatRelay adds its classes here,
 * and the streaming rigs theirs.
 */
export const REQUEST_CLASSES: RequestClassRow[] = [
  { name: 'send', method: 'POST', path: MESSAGES },
  {
    name: 'history-page',
    method: 'GET',
    path: MESSAGES,
    query: 'before',
    within: 'history',
    empty: []
  },
  { name: 'history', method: 'GET', path: MESSAGES, empty: [] },
  {
    name: 'preferences',
    method: 'PATCH',
    path: /^\/api\/v1\/chat\/conversations\/([^/]+)\/preferences$/
  },
  { name: 'epochs', method: 'GET', path: EPOCHS, query: 'boxesAfter' },
  { name: 'epoch-post', method: 'POST', path: EPOCHS },
  {
    name: 'attachment',
    method: 'GET',
    path: /^\/api\/v1\/chat\/attachments\/[^/]+$/
  },
  {
    // A team's, league's or division's group read (the app's `group`, its page's
    // detail); its group's id is in the conversation slot, so a rule's
    // `conversation` names the group.
    name: 'group-read',
    method: 'GET',
    path: /^\/api\/v1\/(?:teams(?!\/search$)|leagues|divisions)\/([^/]+)$/
  },
  {
    // A league's Umpire requirements list; the league's id is in the
    // conversation slot.
    name: 'umpire-requirements-read',
    method: 'GET',
    path: /^\/api\/v1\/leagues\/([^/]+)\/umpire-requirements$/
  },
  {
    // A season's own read (its page's detail); the season's id is in the
    // conversation slot.
    name: 'season-read',
    method: 'GET',
    path: /^\/api\/v1\/seasons\/([^/]+)$/
  },
  {
    name: 'person-by-slug',
    method: 'GET',
    path: /^\/api\/v1\/users$/,
    query: 'slug'
  },
  {
    name: 'player',
    method: 'GET',
    path: /^\/api\/v1\/players\/[^/]+$/
  },
  { name: 'dm-reach', method: 'GET', path: /^\/api\/v1\/chat\/dm-reach$/ },
  { name: 'dm-start', method: 'POST', path: /^\/api\/v1\/chat\/dms$/ },
  ...PAGES.map(([name, method, path, query]) => ({
    name,
    method,
    path: new RegExp(`^/api/v1${path.replace(/:(?=\/|$)/g, '[^/]+')}$`),
    query
  })),
  {
    name: 'socket',
    method: 'GET',
    path: /^\/socket$/,
    actions: ['fail', 'defer', 'hold-then-release', 'hold-then-fail']
  },
  // A game's cameras, as the owner's camera panel reads them: the game is the conversation.
  {
    name: 'live-streams',
    method: 'GET',
    path: /^\/api\/v1\/games\/([^/]+)\/live-streams$/
  }
]

export const RULE_ACTIONS = [
  'fail',
  'defer',
  'empty',
  'without',
  'hold-then-release',
  'hold-then-fail'
] as const
export type RuleAction = (typeof RULE_ACTIONS)[number]

/** A request a rule may act on: its class, method, path, conversation and parsed query. */
export interface ClassedRequest {
  class: string
  method: string
  /** Without its query. */
  path: string
  conversation: string | null
  /** Each query parameter: `before`, `after` and `limit` as numbers when integers, any other as its string. */
  query: Record<string, string | number>
}

/** The query parameters a history page reads as numbers. */
const NUMBER_PARAMETERS = new Set(['before', 'after', 'limit'])

/**
 * A query as an object, `before`, `after` and `limit` as numbers when they are
 * integers and any other parameter as its string: `?before=412&limit=50&boxesAfter=5`
 * is `{ before: 412, limit: 50, boxesAfter: '5' }`.
 */
export function parsedQuery(
  search: URLSearchParams
): Record<string, string | number> {
  const query: Record<string, string | number> = {}
  for (const [name, value] of search) {
    query[name] =
      NUMBER_PARAMETERS.has(name) && /^-?\d+$/.test(value)
        ? Number(value)
        : value
  }
  return query
}

/** The class of a request, or null when it is in none. */
export function requestClass(
  method: string,
  url: string,
  classes: RequestClassRow[] = REQUEST_CLASSES
): ClassedRequest | null {
  const parsed = new URL(url, 'http://rules')
  for (const row of classes) {
    if (row.method !== method) continue
    const found = row.path.exec(parsed.pathname)
    if (found == null) continue
    if (row.query != null && !parsed.searchParams.has(row.query)) continue
    return {
      class: row.name,
      method,
      path: parsed.pathname,
      conversation: found[1] ?? null,
      query: parsedQuery(parsed.searchParams)
    }
  }
  return null
}

/** A rule as `PUT /__e2e/rules` takes it. */
export interface RuleSpec {
  class: string
  action: RuleAction
  person?: string
  conversation?: string
  beforeAtMost?: number
  times?: number
  holdMs?: number
  status?: number
  code?: string
  /** What `without` leaves out of the JSON object answered. */
  fields?: string[]
}

/** An installed rule, as the routes answer it. */
export interface RuleView extends RuleSpec {
  id: string
  /** Requests it has claimed. */
  matched: number
  /** Requests it holds now. */
  held: number
}

/** The longest a hold lasts, and how long a `defer` without `holdMs` waits. */
export const HOLD_CAP_MS = 600_000
export const FAIL_MESSAGE = 'The fault server failed this request'

const RULE_KEYS = new Set([
  'class',
  'action',
  'person',
  'conversation',
  'beforeAtMost',
  'times',
  'holdMs',
  'status',
  'code',
  'fields'
])

const isInteger = (value: unknown, low: number, high: number): boolean =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= low &&
  value <= high

/** What is wrong with a rule, or null when it can be installed. */
export function ruleProblem(
  body: unknown,
  classes: RequestClassRow[] = REQUEST_CLASSES
): string | null {
  if (body == null || typeof body !== 'object' || Array.isArray(body))
    return 'a rule is an object'
  const rule = body as Record<string, unknown>
  const unknown = Object.keys(rule).filter(key => !RULE_KEYS.has(key))
  if (unknown.length > 0) return `a rule has no ${unknown.join(', ')}`
  const row = classes.find(one => one.name === rule.class)
  if (row == null)
    return `class is one of ${[...new Set(classes.map(one => one.name))].join(', ')}`
  if (!RULE_ACTIONS.includes(rule.action as RuleAction))
    return `action is one of ${RULE_ACTIONS.join(', ')}`
  const action = rule.action as RuleAction
  if (row.actions != null && !row.actions.includes(action))
    return `a ${row.name} rule takes only ${row.actions.join(', ')}`
  if (action === 'empty' && row.empty === undefined)
    return `a ${row.name} rule cannot answer empty`
  for (const key of ['person', 'conversation'])
    if (
      rule[key] !== undefined &&
      (typeof rule[key] !== 'string' || rule[key] === '')
    )
      return `${key} is an id`
  if (rule.beforeAtMost !== undefined) {
    if (!isInteger(rule.beforeAtMost, 0, Number.MAX_SAFE_INTEGER))
      return 'beforeAtMost is a whole number'
    if (row.name !== 'history-page' && row.name !== 'history')
      return 'beforeAtMost narrows only a history or history-page rule'
  }
  if (rule.times !== undefined && !isInteger(rule.times, 1, 100))
    return 'times is from 1 to 100'
  if (rule.holdMs !== undefined && !isInteger(rule.holdMs, 1, HOLD_CAP_MS))
    return `holdMs is from 1 to ${HOLD_CAP_MS}`
  if (rule.status !== undefined && !isInteger(rule.status, 400, 599))
    return 'status is from 400 to 599'
  if ((action === 'without') !== (rule.fields !== undefined))
    return 'fields go with the action without, and it needs them'
  if (
    rule.fields !== undefined &&
    (!Array.isArray(rule.fields) ||
      rule.fields.length === 0 ||
      !rule.fields.every(field => typeof field === 'string' && field !== ''))
  )
    return 'fields is a list of names'
  if (rule.code !== undefined) {
    try {
      asErrorCode(rule.code)
    } catch {
      return 'code is an API error code, such as internal or forbidden'
    }
  }
  return null
}

/** What a rule did, for the recording. */
export type RuleEvent =
  | {
      type: 'rule-matched'
      at: number
      rule: string
      class: string
      action: RuleAction
      method: string
      path: string
      person: string | null
      conversation: string | null
      query: Record<string, string | number>
    }
  | {
      type: 'rule-settled'
      at: number
      rule: string
      class: string
      person: string | null
      conversation: string | null
      /** Why it was settled now: `closed` when its client left first. */
      by: 'release' | 'clear' | 'hold' | 'closed'
      /** What happened to the request. */
      outcome: 'forwarded' | 'failed' | 'dropped'
      /** What a failed request was answered; null for the others. */
      status: number | null
    }

/** A reply's JSON object without `fields`; anything else as it is. */
export function withoutFields(value: unknown, fields: string[]): unknown {
  if (value == null || typeof value !== 'object' || Array.isArray(value))
    return value
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => !fields.includes(name))
  )
}

/** The timers holds use; the real ones by default, a fake clock in tests. */
export interface RuleTimers {
  set: (run: () => void, ms: number) => unknown
  clear: (timer: unknown) => void
}

const REAL_TIMERS: RuleTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: timer => {
    clearTimeout(timer as ReturnType<typeof setTimeout>)
  }
}

interface Held {
  rule: Rule
  request: ClassedRequest
  person: string | null
  timer: unknown
  settle: (by: 'release' | 'clear' | 'hold') => void
}

/** What a hold does with the client it holds: a request's or an upgrade's. */
interface HeldClient {
  /** Calls `left` when the client goes; returns how to stop watching for it. */
  watch: (left: () => void) => () => void
  fail: () => void
  forward: () => void
}

interface Rule extends RuleSpec {
  id: string
  matched: number
  held: Set<Held>
}

function failBody(rule: RuleSpec): string {
  return JSON.stringify({
    code: rule.code ?? 'internal',
    message: FAIL_MESSAGE
  })
}

export interface RequestRulesOptions {
  classes?: RequestClassRow[]
  /** Told of each match and settlement. */
  onEvent?: (event: RuleEvent) => void
  now?: () => number
  timers?: RuleTimers
}

/** The installed rules and the requests they hold. */
export class RequestRules {
  readonly classes: RequestClassRow[]
  private readonly rules: Rule[] = []
  private next = 1
  private readonly left = new WeakMap<IncomingMessage, string[]>()
  private readonly onEvent: (event: RuleEvent) => void
  private readonly now: () => number
  private readonly timers: RuleTimers

  constructor(options: RequestRulesOptions = {}) {
    this.classes = options.classes ?? REQUEST_CLASSES
    this.onEvent = options.onEvent ?? (() => {})
    this.now = options.now ?? Date.now
    this.timers = options.timers ?? REAL_TIMERS
  }

  /** Installs a rule `ruleProblem` accepted, last in matching order. */
  install(spec: RuleSpec): RuleView {
    const rule: Rule = {
      ...spec,
      id: `r${this.next++}`,
      matched: 0,
      held: new Set()
    }
    this.rules.push(rule)
    return this.view(rule)
  }

  /** Every installed rule, in matching order. */
  list(): RuleView[] {
    return this.rules.map(rule => this.view(rule))
  }

  /** The class of a request, by these rules' classes. */
  classOf(method: string, url: string): ClassedRequest | null {
    return requestClass(method, url, this.classes)
  }

  /**
   * The live rules a request fits apart from who sent it: none means the
   * request is left alone, and one naming a person means its person is needed.
   */
  candidates(request: ClassedRequest): RuleView[] {
    return this.rules
      .filter(rule => this.fits(rule, request))
      .map(rule => this.view(rule))
  }

  /** The first live rule for this request and person, without claiming it. */
  match(request: ClassedRequest, person: string | null): RuleView | undefined {
    const rule = this.find(request, person)
    return rule == null ? undefined : this.view(rule)
  }

  /**
   * Claims the first live rule for this request and person, synchronously,
   * so two requests never take one last claim; undefined when none matches.
   */
  claim(request: ClassedRequest, person: string | null): RuleView | undefined {
    const rule = this.find(request, person)
    if (rule == null) return undefined
    rule.matched++
    this.onEvent({
      type: 'rule-matched',
      at: this.now(),
      rule: rule.id,
      class: request.class,
      action: rule.action,
      method: request.method,
      path: request.path,
      person,
      conversation: request.conversation,
      query: request.query
    })
    return this.view(rule)
  }

  /**
   * Does what a claimed rule says to a request: answers `fail` and `empty`
   * now, forwards a `without` marked for the proxy (`leftOut`), and holds the
   * others until they settle, when `forward` sends the request on or it is
   * failed.
   */
  act(
    claimed: RuleView,
    request: ClassedRequest,
    person: string | null,
    req: IncomingMessage,
    res: ServerResponse,
    forward: () => void
  ): void {
    const rule = this.byId(claimed.id)!
    if (rule.action === 'fail') {
      req.resume()
      this.fail(rule, res)
      return
    }
    if (rule.action === 'empty') {
      req.resume()
      const row = this.classes.find(one => one.name === request.class)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(row?.empty ?? []))
      return
    }
    if (rule.action === 'without') {
      this.left.set(req, rule.fields ?? [])
      forward()
      return
    }
    this.hold(rule, request, person, {
      watch: left => {
        res.once('close', left)
        return () => res.off('close', left)
      },
      fail: () => {
        this.fail(rule, res)
      },
      forward
    })
  }

  /** What the reply to a request goes on without, when a rule said so. */
  leftOut(req: IncomingMessage): string[] | undefined {
    return this.left.get(req)
  }

  /**
   * Does what a claimed rule says to a socket upgrade: refuses a `fail` now,
   * and holds the others until they settle, when `forward` sends the upgrade
   * on or it is refused. The caller keeps reading `socket` while it is held,
   * which is how a client that leaves is seen.
   */
  actUpgrade(
    claimed: RuleView,
    request: ClassedRequest,
    person: string | null,
    socket: Duplex,
    forward: () => void
  ): void {
    const rule = this.byId(claimed.id)!
    const fail = (): void => {
      this.refuseUpgrade(rule, socket)
    }
    if (rule.action === 'fail') {
      fail()
      return
    }
    this.hold(rule, request, person, {
      watch: left => {
        socket.once('end', left)
        socket.once('close', left)
        return () => {
          socket.off('end', left)
          socket.off('close', left)
        }
      },
      fail,
      forward
    })
  }

  /** Refuses a socket upgrade as a rule says, on the raw socket. */
  refuseUpgrade(rule: RuleSpec, socket: Duplex): void {
    const status = rule.status ?? 503
    const body = failBody(rule)
    socket.end(
      `HTTP/1.1 ${status} ${REASONS[status] ?? 'Error'}\r\n` +
        'content-type: application/json\r\n' +
        `content-length: ${Buffer.byteLength(body)}\r\n` +
        'connection: close\r\n\r\n' +
        body
    )
  }

  /** Settles what a rule holds now; null for no such rule. The rule stays. */
  release(id: string): number | null {
    const rule = this.byId(id)
    return rule == null ? null : this.settleAll(rule, 'release')
  }

  /** Removes one rule, or every rule, settling what each held; null for no such rule. */
  clear(id?: string): { cleared: string[]; settled: number } | null {
    const gone =
      id == null ? [...this.rules] : this.rules.filter(rule => rule.id === id)
    if (id != null && gone.length === 0) return null
    let settled = 0
    for (const rule of gone) {
      this.rules.splice(this.rules.indexOf(rule), 1)
      settled += this.settleAll(rule, 'clear')
    }
    return { cleared: gone.map(rule => rule.id), settled }
  }

  private hold(
    rule: Rule,
    request: ClassedRequest,
    person: string | null,
    client: HeldClient
  ): void {
    const entry: Held = {
      rule,
      request,
      person,
      timer: undefined,
      settle: by => {
        this.timers.clear(entry.timer)
        rule.held.delete(entry)
        unwatch()
        const fails = rule.action === 'hold-then-fail'
        this.settled(entry, by, fails ? 'failed' : 'forwarded')
        if (fails) client.fail()
        else client.forward()
      }
    }
    const dropped = (): void => {
      this.timers.clear(entry.timer)
      rule.held.delete(entry)
      unwatch()
      this.settled(entry, 'closed', 'dropped')
    }
    rule.held.add(entry)
    const unwatch = client.watch(dropped)
    entry.timer = this.timers.set(() => {
      entry.settle('hold')
    }, rule.holdMs ?? HOLD_CAP_MS)
  }

  private settleAll(rule: Rule, by: 'release' | 'clear'): number {
    const held = [...rule.held]
    for (const entry of held) entry.settle(by)
    return held.length
  }

  private settled(
    entry: Held,
    by: 'release' | 'clear' | 'hold' | 'closed',
    outcome: 'forwarded' | 'failed' | 'dropped'
  ): void {
    this.onEvent({
      type: 'rule-settled',
      at: this.now(),
      rule: entry.rule.id,
      class: entry.request.class,
      person: entry.person,
      conversation: entry.request.conversation,
      by,
      outcome,
      status: outcome === 'failed' ? (entry.rule.status ?? 503) : null
    })
  }

  private fail(rule: Rule, res: ServerResponse): void {
    res.writeHead(rule.status ?? 503, { 'content-type': 'application/json' })
    res.end(failBody(rule))
  }

  private fits(rule: Rule, request: ClassedRequest): boolean {
    if (rule.times != null && rule.matched >= rule.times) return false
    const row = this.classes.find(one => one.name === request.class)
    if (rule.class !== request.class && rule.class !== row?.within) return false
    if (rule.conversation != null && rule.conversation !== request.conversation)
      return false
    if (rule.beforeAtMost != null) {
      const before = request.query.before
      if (typeof before !== 'number' || before > rule.beforeAtMost) return false
    }
    return true
  }

  private find(
    request: ClassedRequest,
    person: string | null
  ): Rule | undefined {
    return this.rules.find(
      rule =>
        this.fits(rule, request) &&
        (rule.person == null || rule.person === person)
    )
  }

  private byId(id: string): Rule | undefined {
    return this.rules.find(rule => rule.id === id)
  }

  private view(rule: Rule): RuleView {
    const { held, ...rest } = rule
    return { ...rest, held: held.size }
  }
}

const REASONS: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout'
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * The rules routes under /__e2e/, for the fault server's `controlRoutes`;
 * false when `route` is not one of them.
 *
 *   PUT    /__e2e/rules  { rule }          { rule }, with its id, matched 0 and held 0
 *   GET    /__e2e/rules                    { rules }, each with its live counts
 *   POST   /__e2e/rules/<id>/release       { settled }; the rule stays
 *   DELETE /__e2e/rules/<id>               { cleared: [id], settled }
 *   DELETE /__e2e/rules                    { cleared: [ids], settled }
 */
export function rulesRoute(
  rules: RequestRules,
  route: string,
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  if (route !== 'rules' && !route.startsWith('rules/')) return false
  const method = req.method ?? 'GET'
  const release = /^rules\/([^/]+)\/release$/.exec(route)
  const one = /^rules\/([^/]+)$/.exec(route)
  if (route === 'rules' && method === 'GET') {
    json(res, 200, { rules: rules.list() })
  } else if (route === 'rules' && method === 'PUT') {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      let body: unknown
      try {
        body = JSON.parse(Buffer.concat(chunks).toString())
      } catch {
        json(res, 400, { error: 'the body is not JSON' })
        return
      }
      const problem = ruleProblem(body, rules.classes)
      if (problem != null) {
        json(res, 400, { error: problem })
        return
      }
      json(res, 200, { rule: rules.install(body as RuleSpec) })
    })
  } else if (route === 'rules' && method === 'DELETE') {
    json(res, 200, rules.clear())
  } else if (release != null && method === 'POST') {
    const settled = rules.release(release[1])
    if (settled == null) json(res, 404, { error: `no rule ${release[1]}` })
    else json(res, 200, { settled })
  } else if (one != null && method === 'DELETE') {
    const cleared = rules.clear(one[1])
    if (cleared == null) json(res, 404, { error: `no rule ${one[1]}` })
    else json(res, 200, cleared)
  } else {
    json(res, 404, { error: `no route ${method} /__e2e/${route}` })
  }
  return true
}
