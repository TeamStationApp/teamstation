/**
 * The chat2 fixture's `fault`, `clear-fault` and `snapshot` actions on a
 * pool stack, answered through the stack's fault server: its request rules
 * (`/__e2e/rules`, `e2e/faults/requestRules.ts`) and its recording
 * (`/__e2e/recording`, `e2e/faults/chatRecording.ts`). Each answer has the
 * shape the conversation scenarios read from the private chat2 fixture
 * proxy, so they run unchanged.
 */
import type { StackControl } from '../../core/spec'

type Json = Record<string, unknown>

/** The chat2 actions this adapter answers. */
export type FixtureProxyAction = 'fault' | 'clear-fault' | 'snapshot'

/** A chat2 fault phase's request class. */
const PHASE_CLASSES: Record<string, string> = {
  send: 'send',
  preferences: 'preferences',
  'history-jump': 'history-page',
  'history-original': 'history-page'
}

/** A chat2 fault mode's rule action; no mode is `fail`. */
const MODE_ACTIONS: Record<string, string> = {
  fail: 'fail',
  defer: 'defer',
  empty: 'empty'
}

/** The recording's event types, by the names the chat2 scenarios read. */
const EVENT_NAMES: Record<string, string> = {
  'rule-matched': 'fault-matched',
  'rule-settled': 'deferred-closed',
  'history-page': 'history-response'
}

/** A request the page made itself, off the app's host. */
export interface PageRequest {
  method: string
  path: string
}

export interface FixtureProxy {
  answer: (action: FixtureProxyAction, detail?: Json) => Promise<Json>
  /** Keeps one of the page's own requests for `snapshot` `media`. */
  pageRequest: (request: PageRequest) => void
}

/** A detail field as a query value: ids and event numbers; absent when empty. */
const text = (value: unknown): string | undefined =>
  typeof value === 'string' || typeof value === 'number'
    ? value === ''
      ? undefined
      : String(value)
    : undefined

function recordingQuery(filter: Record<string, string | undefined>): string {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(filter))
    if (value != null) query.set(name, value)
  const rendered = query.toString()
  return rendered === '' ? 'recording' : 'recording?' + rendered
}

/**
 * `viewerId` is the surface viewer's user id: the person of any action whose
 * body names none. `now` is the harness clock the page requests and the
 * handed-out `lastEvent`s are stamped with.
 */
export function fixtureProxy(
  control: Pick<StackControl, 'call'>,
  now: () => number,
  viewerId: string
): FixtureProxy {
  const page: Array<PageRequest & { at: number }> = []
  // The rules this fixture installed and has not deleted: `clear-fault`
  // deletes only these, never another caller's (a chat fault relay's gates).
  const installed = new Set<string>()
  // When each `lastEvent` was first handed out, on the harness clock, so a
  // media snapshot after it takes the page requests from that moment on.
  const handedOut = new Map<number, number>()
  const remember = (lastEvent: number): void => {
    if (!handedOut.has(lastEvent)) handedOut.set(lastEvent, now())
  }

  const fault = async (detail: Json): Promise<Json> => {
    const phase = String(detail.phase)
    const kind = PHASE_CLASSES[phase]
    if (kind == null)
      throw new Error(`no request class for the fault phase ${phase}`)
    const mode = text(detail.mode) ?? 'fail'
    const action = MODE_ACTIONS[mode]
    if (action == null)
      throw new Error(`no rule action for the fault mode ${mode}`)
    const person = text(detail.viewerId) ?? viewerId
    const conversation = text(detail.conversationId)
    const rule: Json = { class: kind, action, person }
    if (conversation != null) rule.conversation = conversation
    if (detail.beforeAtMost != null)
      rule.beforeAtMost = Number(detail.beforeAtMost)
    if (detail.remaining != null) rule.times = Number(detail.remaining)
    const answered = (await control.call('PUT', 'rules', rule)) as {
      rule: Json
    }
    const id = String(answered.rule.id)
    installed.add(id)
    return {
      ok: true,
      rule: {
        id,
        mode,
        viewerId: person,
        conversationId: conversation,
        remaining: answered.rule.times,
        phase
      }
    }
  }

  /** Deletes each rule this fixture installed; one already gone (404) is cleared. */
  const clearFault = async (): Promise<Json> => {
    let settled = 0
    let failure: { error: unknown } | undefined
    for (const id of [...installed]) {
      const route = `rules/${id}`
      try {
        const cleared = (await control.call('DELETE', route)) as {
          settled: number
        }
        settled += cleared.settled
        installed.delete(id)
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes(`answered DELETE ${route} with 404`)
        )
          installed.delete(id)
        else failure ??= { error }
      }
    }
    if (failure != null) throw failure.error
    return { ok: true, cleared: true, settled }
  }

  const events = async (
    filter: Record<string, string | undefined>
  ): Promise<{ events: Json[]; lastEvent: number }> => {
    const answered = (await control.call('GET', recordingQuery(filter))) as {
      events: Json[]
      lastEvent: number
    }
    remember(answered.lastEvent)
    return answered
  }

  const media = async (detail: Json): Promise<Json> => {
    const after = Number(detail.afterEvent ?? 0)
    // An attachment request has no conversation, so the recording is never
    // filtered by one here.
    const recorded = await events({
      after: String(after),
      person: text(detail.viewerId) ?? viewerId,
      type: 'media-request'
    })
    let since = -Infinity
    if (after > 0) {
      const moment = handedOut.get(after)
      if (moment == null)
        throw new Error(`event ${after} was never handed out as a lastEvent`)
      since = moment
    }
    return {
      ok: true,
      events: [
        ...recorded.events,
        ...page
          .filter(request => request.at >= since)
          .map(request => ({
            type: 'media-request',
            source: 'page',
            ...request
          }))
      ],
      lastEvent: recorded.lastEvent
    }
  }

  const snapshot = async (detail: Json): Promise<Json> => {
    if (detail.kind === 'socket') {
      const person = text(detail.viewerId)
      const { sockets } = (await control.call(
        'GET',
        person == null
          ? 'recording/sockets'
          : 'recording/sockets?' + new URLSearchParams({ person }).toString()
      )) as { sockets: Json[] }
      return { ok: true, activeSockets: sockets }
    }
    if (detail.kind === 'media') return await media(detail)
    const recorded = await events({
      after: text(detail.afterEvent),
      person: text(detail.viewerId) ?? viewerId,
      conversation: text(detail.conversationId)
    })
    return {
      ok: true,
      events: recorded.events.map(event => {
        const type = String(event.type)
        const renamed: Json = { ...event, type: EVENT_NAMES[type] ?? type }
        if (type === 'rule-matched') renamed.mode = event.action
        return renamed
      }),
      lastEvent: recorded.lastEvent
    }
  }

  return {
    answer: async (action, detail = {}) => {
      switch (action) {
        case 'fault':
          return await fault(detail)
        case 'clear-fault':
          return await clearFault()
        case 'snapshot':
          return await snapshot(detail)
        default:
          throw new Error(`the fixture proxy has no action ${String(action)}`)
      }
    },
    pageRequest: request => {
      page.push({ method: request.method, path: request.path, at: now() })
    }
  }
}
