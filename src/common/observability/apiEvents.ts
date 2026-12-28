import { errorStatus, HttpError } from '../errors'
import type { EventName, Property } from './contract'

export interface AnalyticsSink {
  (event: EventName, properties: Record<string, Property>): void
  /**
   * Asks for `record` to run if the page goes away, and answers how to take
   * that back. A sink without it, a plain function, records nothing then.
   */
  onLeaving?: (record: () => void) => () => void
}

/** Closed route catalog. Bodies, URLs, search terms and invite codes never reach a sink. */
export async function observeApi<T>(
  method: string,
  path: string,
  work: () => Promise<T>,
  capture?: () => AnalyticsSink
): Promise<T> {
  let sink: AnalyticsSink | undefined
  try {
    sink = capture?.()
  } catch {}
  const send: AnalyticsSink = (event, properties) => {
    try {
      sink?.(event, properties)
    } catch {}
  }
  const route = path.split('?')[0]
  const group =
    /^\/(teams|divisions|seasons|leagues)(?:\/((?:tem|sea|szn|lea)_[A-Za-z0-9_-]{1,96}))?$/.exec(
      route
    )
  const follow =
    /^\/me\/follows\/(team|division|league)\/((?:tem|sea|lea)_[A-Za-z0-9_-]{1,96})$/.exec(
      route
    )
  const invite = /^\/join\/[^/]+\/redeem$/.test(route) && method === 'POST'
  const join = /^\/join\/[^/]+\/email-code$/.test(route) && method === 'POST'
  const createEvent =
    ['/events', '/game-requests'].includes(route) && method === 'POST'
  const playback = /^\/videos\/vid_[A-Za-z0-9_-]{1,96}\/playback$/.test(route)
  const op =
    follow != null
      ? 'follow'
      : invite
        ? 'invite'
        : join
          ? 'join'
          : createEvent || (group != null && method === 'POST')
            ? 'create'
            : group != null
              ? 'search'
              : playback
                ? 'playback'
                : undefined
  const kind =
    group?.[1] === 'teams'
      ? 'team'
      : group?.[1] === 'divisions'
        ? 'division'
        : group?.[1] === 'seasons'
          ? 'season'
          : 'league'
  if (join || invite) send('join_requested', {})
  // A follow or unfollow is recorded once, by whichever comes first: its
  // answer, or the page going away before it. The server keeps a change left
  // behind, and the page that made it never hears the answer.
  let followChange: Record<string, Property> | undefined =
    follow != null && ['PUT', 'DELETE'].includes(method)
      ? { id: follow[2], ty: follow[1], ok: method === 'PUT' }
      : undefined
  const recordFollow = (): void => {
    if (followChange == null) return
    send('follow_changed', followChange)
    followChange = undefined
  }
  let takeBack: (() => void) | undefined
  if (followChange != null) {
    try {
      takeBack = sink?.onLeaving?.(recordFollow)
    } catch {}
  }
  let result: T
  try {
    result = await work()
  } catch (error) {
    if (op != null) {
      const code = error instanceof HttpError ? error.code : 'internal'
      const status = errorStatus[code]
      send('api_failed', {
        op,
        ec:
          code === 'offline'
            ? 'offline'
            : code === 'rateLimited'
              ? 'rate_limited'
              : status < 500
                ? 'invalid'
                : 'internal',
        ...(status === 0 ? {} : { status })
      })
    }
    throw error
  } finally {
    try {
      takeBack?.()
    } catch {}
  }
  const data =
    result != null && typeof result === 'object'
      ? (result as Record<string, unknown>)
      : {}
  const entityId = (value: unknown): Record<string, Property> =>
    typeof value === 'string' &&
    /^(?:tem|sea|szn|lea|gam)_[A-Za-z0-9_-]{1,96}$/.test(value)
      ? { id: value }
      : {}
  recordFollow()
  if (group != null) {
    if (method === 'GET' && group[2] != null)
      send('group_viewed', { id: group[2], ty: kind })
    if (method === 'GET' && /[?&]query=/.test(path) && Array.isArray(result))
      send('search_submitted', { n: Math.min(1000000, result.length) })
    if (method === 'POST')
      send('group_created', { ty: kind, ...entityId(data.id), ok: true })
  }
  if (invite) send('invite_accepted', { ok: true })
  // A submitted approval request may have no game yet. Count creation only
  // when the response confirms a committed game, never its proposed ID.
  if (
    createEvent &&
    (route === '/events' ||
      (data.status === 'accepted' && typeof data.gameId === 'string'))
  )
    send('event_created', {
      ty: 'game',
      ...entityId(data.gameId ?? data.id),
      ok: true
    })
  return result
}
