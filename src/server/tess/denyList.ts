/**
 * What Tess may never ask the API for, whatever the person she acts for may
 * do. Both of her tools check here first: `api_get` for
 * reads, and `confirmChange` before a change is even shown to be confirmed;
 * and the loopback checks again, on the path its URL normalizes to, before
 * anything is sent.
 *
 * Paths are the API's own, under `/api/v1`, written without that prefix
 * (`/teams/t1/games`). A refusal is a sentence the model reads as its tool's
 * error, so it can say why it cannot help.
 */

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** The GraphQL API, which Tess reads with `graphql_query`. */
export const GRAPHQL_PATH = '/graphql'

/** A path as the loopback sends it: under `/api/v1`, already checked. */
export interface ApiPath {
  /** The path below `/api/v1`, starting with `/`, exactly as it will be sent. */
  path: string
  /** Its query string, `?…`, or empty. */
  search: string
}

/** A route no tool may reach, by method, and what the model is told of it. */
export interface Denied {
  /** Every method when absent. */
  methods?: readonly ApiMethod[]
  route: RegExp
  why: string
}

const WRITES: readonly ApiMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE']

const ON_ACCOUNT = 'The person does this themselves on the Account page.'
const THEIR_DEVICES = "The person's own devices do this."
const CHAT_IS_SEALED =
  "Tess may not send this to the chat API: it is a key or something sealed on the person's device. Use chat_list, chat_read and chat_change instead."

/**
 * Everything Tess may not reach. An API key with every permission reaches
 * none of it either (`KEPT_REFUSED` in `auth/apiKeyFamilies.ts`), but for
 * other people's accounts, which a node administrator's key may read and
 * change; `denyList.test.ts` holds this list to that one. These belong to the
 * person and never to a machine acting for them: how they sign in, their own
 * age, deleting the account, its keys, and what their devices do, the keys and
 * sealed messages of their chats among it (`chatTools.ts` is her way into
 * those). Everything
 * else is open to her as it is to them: each route's own checks decide, and
 * each change waits for their Confirm.
 */
export const DENIED: readonly Denied[] = [
  {
    route: /^\/auth(\/|$)/,
    why: 'Tess may not sign anybody in or out, or pair a TV. The person does this themselves in the app.'
  },
  {
    route: /^\/oauth(\/|$)/,
    why: 'Tess may not approve another app. The person does this themselves on the page that asks.'
  },
  {
    route: /^\/me\/tess(\/|$)/,
    why: "Tess may not use her own routes. The person's app does this."
  },
  {
    route: /^\/dictation(\/|$)/,
    why: 'Tess may not dictate a game. The person does this on the scoring screen.'
  },
  {
    route: /^\/me\/account\/password(\/|$)/,
    why: `Tess may not change or reset a password. ${ON_ACCOUNT}`
  },
  {
    route: /^\/me\/account\/age$/,
    why: `Tess may not read or set the person's own age. ${ON_ACCOUNT}`
  },
  {
    methods: ['DELETE'],
    route: /^\/me\/account$/,
    why: `Tess may not delete an account. ${ON_ACCOUNT}`
  },
  {
    route: /^\/me\/api-keys(\/|$)/,
    why: `Tess may not read, make or revoke API keys. ${ON_ACCOUNT}`
  },
  {
    route: /^\/me\/builds$/,
    why: 'Tess may not read the test builds link. The person finds it in the app.'
  },
  {
    route: /^\/device-event-control(\/|$)/,
    why: `Tess may not read the device event-control key. ${THEIR_DEVICES}`
  },
  {
    route: /^\/(push|me\/push-registrations)(\/|$)/,
    why: `Tess may not register a device for push notifications. ${THEIR_DEVICES}`
  },
  {
    // The Director's own app claims a game and reports on it as it films.
    methods: WRITES,
    route: /^\/director\/events(\/|$)/,
    why: "Tess may not act as TS Director's camera. The person films with TS Director."
  },
  {
    // Who signed in where and when: for a node administrator's own eyes.
    route: /^\/node\/(logins|sessions)$/,
    why: 'Tess may not read sign-ins or sessions. A node administrator does this themselves in the app.'
  },
  {
    route: /^\/users\/[^/]+\/account(\/|$)/,
    why: "Tess may not read or change another person's account. A node administrator does this themselves in User Management."
  },
  {
    // Changing their node role is not refused.
    methods: ['GET'],
    route: /^\/users\/[^/]+\/administration$/,
    why: "Tess may not read another person's account. A node administrator does this themselves in User Management."
  },
  {
    methods: ['POST'],
    route:
      /^\/chat\/(devices(\/[^/]+\/resume)?|identity\/reset|puk|links\/[^/]+\/approve|grants|reports|conversations\/[^/]+\/(epochs|messages))$/,
    why: CHAT_IS_SEALED
  },
  {
    methods: ['PUT'],
    route: /^\/chat\/(identity|attachments\/[^/]+\/parts\/[^/]+)$/,
    why: CHAT_IS_SEALED
  }
]

/** User Management's people search: the `/users` collection's directory view. */
const DIRECTORY = /(^|[?&])view=directory(&|$)/

/** Everyone on the node, as User Management reads them. */
function readsDirectory(checked: ApiPath): boolean {
  return (
    checked.path.replace(/\/$/, '').toLowerCase() === '/users' &&
    DIRECTORY.test(checked.search.slice(1).toLowerCase())
  )
}

/**
 * Routes that treat a machine acting for the person differently from the
 * person, and that Tess may still use, getting what a machine gets. Every
 * mounted route whose handler asks `activeHuman` or `isMachine` is either
 * denied above or listed here, and `denyList.test.ts` fails on one that is
 * neither.
 */
export const ALLOWED_PERSON_ROUTES: readonly string[] = [
  // City search: a machine gets the built-in catalogue, not Google's
  // suggestions, which are paid for per person.
  'GET /locations',
  'GET /locations/{id}',
  // Replay reads and scoring posts exempt machines from the installed app's
  // protocol floor.
  'GET /games/{gameId}/events',
  'POST /games/{gameId}/events',
  'GET /games/{gameId}/box-score',
  // The Player page's read: a machine is not given the player's slug, whose
  // letters are their name.
  'GET /players/{userId}'
]

/**
 * The path a tool was given, checked and split, or the reason it is refused.
 * It must be an absolute path below `/api/v1` (the prefix itself may be
 * written or left out), with no scheme, no `.` or `..` segment, no
 * backslash, no empty segment and nothing that decodes into one of those:
 * a URL drops a dot segment, `%2e` too, so `/me/./account` would reach
 * `/me/account` past every rule below.
 */
export function apiPathOf(raw: string): ApiPath | string {
  const text = raw.trim()
  if (!text.startsWith('/') || text.startsWith('//'))
    return 'Give a path under /api/v1, starting with /, such as /teams, not a URL'
  const hash = text.indexOf('#')
  const bare = hash < 0 ? text : text.slice(0, hash)
  const query = bare.indexOf('?')
  let path = query < 0 ? bare : bare.slice(0, query)
  const search = query < 0 ? '' : bare.slice(query)
  if (path === '/api/v1' || path.startsWith('/api/v1/'))
    path = path.slice('/api/v1'.length)
  if (path === '') path = '/'
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return 'That path is not correctly encoded'
  }
  if (
    // eslint-disable-next-line no-control-regex
    /[\\\u0000-\u001f\u007f]/.test(decoded) ||
    decoded.includes('..') ||
    decoded.split('/').includes('.') ||
    decoded.includes('//') ||
    /%2f|%5c/i.test(path)
  )
    return 'That path is not allowed'
  return { path, search }
}

/**
 * Why Tess may not send `method` to `path`, or null when she may. `path` is
 * the checked path from `apiPathOf`. Express matches routes without regard to
 * case and with one trailing slash, so the check does too.
 */
export function refusalOf(method: ApiMethod, path: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return 'That path is not correctly encoded'
  }
  const route = decoded.toLowerCase().replace(/\/$/, '')
  return (
    DENIED.find(
      ({ methods, route: denied }) =>
        denied.test(route) && (methods == null || methods.includes(method))
    )?.why ?? null
  )
}

/**
 * The checked path, or the refusal, for one tool request: `apiPathOf` and
 * then `refusalOf`.
 */
export function checkApiRequest(
  method: ApiMethod,
  raw: string
): ApiPath | string {
  const checked = apiPathOf(raw)
  if (typeof checked === 'string') return checked
  // A view of a collection is in its query, which the path rules never see.
  if (readsDirectory(checked))
    return 'Tess may not search every account. A node administrator can do this themselves in User Management.'
  return refusalOf(method, checked.path) ?? checked
}
