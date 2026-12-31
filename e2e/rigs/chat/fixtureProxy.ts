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

/** Where the page's own requests are read from, for `snapshot` `media`: the browser's network log. */
export interface PageRequests {
  /** The log's position now. */
  mark: () => Promise<number>
  /** The page's requests from a position on (0 is the log's start), in order. It throws when the log let some of them go. */
  since: (mark: number) => Promise<PageRequest[]>
}

export interface FixtureProxy {
  answer: (action: FixtureProxyAction, detail?: Json) => Promise<Json>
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
 * body names none. `page` answers the page's own requests; a phone has none.
 *
 * Each `lastEvent` the adapter answers is its own cursor, one higher at every
 * answer, standing for the recording's last event and the page log's position
 * at that answer. The recording's number alone cannot be one: it does not move
 * while nothing is recorded, so two answers minutes apart would share it, and
 * a media snapshot after the later one would count the page requests made
 * since the earlier one. `afterEvent` 0 is the recording's start.
 */
export function fixtureProxy(
  control: Pick<StackControl, 'call'>,
  viewerId: string,
  page?: PageRequests
): FixtureProxy {
  // The rules this fixture installed and has not deleted: `clear-fault`
  // deletes only these, never another caller's (a chat fault relay's gates).
  const installed = new Set<string>()
  // Cursor n is `cursors[n - 1]`: the recording's last event when it was
  // handed out, and the page log's position then.
  const cursors: Array<{ event: number; mark: number }> = []
  const handOut = async (event: number): Promise<number> => {
    cursors.push({ event, mark: (await page?.mark()) ?? 0 })
    return cursors.length
  }
  const cursor = (
    afterEvent: unknown
  ): { event: number; mark: number; handedOut: boolean } => {
    const n = Number(afterEvent ?? 0)
    if (n === 0) return { event: 0, mark: 0, handedOut: false }
    const found = Number.isInteger(n) && n > 0 ? cursors[n - 1] : undefined
    if (found == null)
      throw new Error(
        `event ${String(afterEvent)} was never handed out as a lastEvent`
      )
    return { ...found, handedOut: true }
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

  /**
   * The recording after `afterEvent`'s event, with a new cursor as
   * `lastEvent`. After a cursor it handed out, it throws when the recording
   * no longer holds the event just past it, since the events between fell
   * off its cap and an absence check would pass on what it cannot see. With
   * no cursor (0) it reads whatever the recording holds.
   */
  const events = async (
    afterEvent: unknown,
    filter: Record<string, string | undefined>
  ): Promise<{ events: Json[]; lastEvent: number; since: number }> => {
    const after = cursor(afterEvent)
    const answered = (await control.call(
      'GET',
      recordingQuery({ after: String(after.event), ...filter })
    )) as { events: Json[]; lastEvent: number; firstEvent?: unknown }
    if (after.handedOut) {
      const first = answered.firstEvent
      if (typeof first !== 'number')
        throw new Error(
          `the recording answered no firstEvent after event ${after.event}`
        )
      if (first > after.event + 1)
        throw new Error(
          `the recording's firstEvent ${first} is past event ${after.event + 1}: ` +
            `events ${after.event + 1}-${first - 1} fell off its cap`
        )
    }
    return {
      events: answered.events,
      lastEvent: await handOut(answered.lastEvent),
      since: after.mark
    }
  }

  const media = async (detail: Json): Promise<Json> => {
    // An attachment request has no conversation, so the recording is never
    // filtered by one here.
    const recorded = await events(detail.afterEvent, {
      person: text(detail.viewerId) ?? viewerId,
      type: 'media-request'
    })
    const requests = (await page?.since(recorded.since)) ?? []
    return {
      ok: true,
      events: [
        ...recorded.events,
        ...requests.map(request => ({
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
    const recorded = await events(detail.afterEvent, {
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
    }
  }
}
