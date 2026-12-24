import { BlockedError, HarnessError } from '../../core/result'
import type { StackControl } from '../../core/spec'
import type { RecordingEvent } from '../../faults/chatRecording'
import { HOLD_CAP_MS, type RuleSpec } from '../../faults/requestRules'

/**
 * The chat fault relay: the legacy relay's control vocabulary (actor, action,
 * gate, delay) over the stack's fault server. Each control is one request
 * rule (`PUT /__e2e/rules`), and the legacy audit rows are read back from the
 * fault server's recording (`GET /__e2e/recording`).
 */

/** One person in one conversation, whose chat requests a control may fault. */
export interface RelayActor {
  userId: string
  conversationId: string
}

/** A legacy audit row: a gate's consumption, or the settlement of what it held. */
export interface RelayAudit {
  gateId: string
  remaining: number
  /** The fault server's clock; for the record only, never compared with `Date.now()`. */
  stackAt: string
  /** A consumption: the rule claimed a request. */
  method?: string
  mode?: 'success' | 'failure' | 'empty'
  /** A settlement. */
  event?: 'delay-released' | 'closed'
  outcome?: 'forwarded' | 'failed' | 'closed'
}

export interface ChatFaultRelay {
  /**
   * `[actor, action, gateId, delay?]` installs one rule; `['clear']` deletes
   * the relay's rules. `delay` is milliseconds up to 60000, or `UNTIL_CLEAR`.
   */
  control: (args: string[]) => Promise<void>
  /** The relay's own rows, in the recording's event order. */
  audit: () => Promise<RelayAudit[]>
  /** Whether the gate's rule holds a request right now. */
  held: (gateId: string) => Promise<boolean>
  /**
   * Why the fault server named nobody for a request's session since the
   * relay's first gate (`person-lookup-failed`), one line each: a request it
   * could not name meets no person's rule, so a wait for a gate names these.
   * Absent on a stand-in that makes no relay.
   */
  lookupFailures?: () => Promise<string[]>
}

/** The `RuleSpec` the relay sends to `PUT rules`: only the classes and actions it uses. */
export interface RuleBody extends RuleSpec {
  person: string
  /** Absent for a class whose path names no conversation. */
  conversation?: string
  class: 'send' | 'history-page' | 'epochs' | 'epoch-post' | 'attachment-part'
  action: 'fail' | 'empty' | 'hold-then-release' | 'hold-then-fail'
  times: number
  holdMs?: number
  status?: 503
}

type Mode = NonNullable<RelayAudit['mode']>

/** Each legacy action: its class, what it does without and with a delay, and its audit mode. */
const ACTIONS: Record<
  string,
  {
    class: RuleBody['class']
    now: 'fail' | 'empty' | undefined
    held: 'hold-then-release' | 'hold-then-fail' | undefined
    mode: Mode
    times?: number
  }
> = {
  send: { class: 'send', now: 'fail', held: 'hold-then-fail', mode: 'failure' },
  failure: {
    class: 'send',
    now: 'fail',
    held: 'hold-then-fail',
    mode: 'failure'
  },
  'pending-failure': {
    class: 'send',
    now: 'fail',
    held: 'hold-then-fail',
    mode: 'failure'
  },
  success: {
    class: 'send',
    now: undefined,
    held: 'hold-then-release',
    mode: 'success'
  },
  'pending-success': {
    class: 'send',
    now: undefined,
    held: 'hold-then-release',
    mode: 'success'
  },
  // A file's upload has no limit of its own, so a send stays pending for as
  // long as a phone takes over what it does meanwhile.
  'pending-upload-failure': {
    class: 'attachment-part',
    now: 'fail',
    held: 'hold-then-fail',
    mode: 'failure'
  },
  'pending-upload-success': {
    class: 'attachment-part',
    now: undefined,
    held: 'hold-then-release',
    mode: 'success'
  },
  page: {
    class: 'history-page',
    now: 'fail',
    held: 'hold-then-fail',
    mode: 'failure'
  },
  empty: {
    class: 'history-page',
    now: 'empty',
    held: undefined,
    mode: 'empty'
  },
  delay: {
    class: 'history-page',
    now: undefined,
    held: 'hold-then-release',
    mode: 'success'
  },
  'history-delay': {
    class: 'epochs',
    now: undefined,
    held: 'hold-then-release',
    mode: 'success'
  },
  'history-failure': {
    class: 'epochs',
    now: 'fail',
    held: 'hold-then-fail',
    mode: 'failure'
  },
  // An outage stays observable through the app's own automatic retries until
  // it is cleared; the count is a failsafe.
  'history-outage': {
    class: 'epochs',
    now: 'fail',
    held: 'hold-then-fail',
    mode: 'failure',
    times: 100
  },
  'epoch-delay': {
    class: 'epoch-post',
    now: undefined,
    held: 'hold-then-release',
    mode: 'success'
  }
}

const GATE_ID = /^[a-zA-Z0-9_-]{1,120}$/
const USER_ID = /^usr_[a-zA-Z0-9_-]+$/
const CONVERSATION_ID = /^cnv_[a-zA-Z0-9_-]+$/
const MAX_DELAY_MS = 60000
/**
 * The delay that holds a request until the relay's `clear` settles it, not
 * on a timer: for a gate that must outlast steps whose length a loaded stack
 * sets. The fault server's own cap (`HOLD_CAP_MS`) is only the backstop.
 */
export const UNTIL_CLEAR = 'until-clear'

/** One legacy action and delay as the rule it installs, or an `Error` naming what is wrong. */
export function relayRule(
  actor: RelayActor,
  action: string,
  delayMs: number | typeof UNTIL_CLEAR
): { rule: RuleBody; times: number; mode: Mode } {
  const spec = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined
  if (spec == null) throw new Error(`unknown relay action "${action}"`)
  if (!USER_ID.test(actor.userId))
    throw new Error(`the relay actor's userId is not a user id`)
  if (!CONVERSATION_ID.test(actor.conversationId))
    throw new Error(`the relay actor's conversationId is not a conversation id`)
  if (
    delayMs !== UNTIL_CLEAR &&
    (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS)
  )
    throw new Error(
      `the relay delay must be an integer from 0 to ${MAX_DELAY_MS} ms, or "${UNTIL_CLEAR}"`
    )
  const verb = delayMs === 0 ? spec.now : spec.held
  if (verb == null)
    throw new Error(
      delayMs === 0
        ? `the relay action "${action}" needs a delay`
        : `the relay action "${action}" takes no delay`
    )
  const times = spec.times ?? 1
  const rule: RuleBody = {
    person: actor.userId,
    ...(spec.class === 'attachment-part'
      ? {}
      : { conversation: actor.conversationId }),
    class: spec.class,
    action: verb,
    times
  }
  if (delayMs === UNTIL_CLEAR) rule.holdMs = HOLD_CAP_MS
  else if (delayMs > 0) rule.holdMs = delayMs
  if (verb === 'fail' || verb === 'hold-then-fail') rule.status = 503
  return { rule, times, mode: spec.mode }
}

/** Whether `error` is the control's own answer to `method route` with `status`. */
function answered(
  error: unknown,
  method: string,
  route: string,
  status: number
): boolean {
  return (
    error instanceof HarnessError &&
    error.message.startsWith(
      `the stack's control answered ${method} ${route} with ${status}`
    )
  )
}

interface Gate {
  ruleId: string
  class: RuleBody['class']
  times: number
  mode: Mode
  /** The relay's own until its `DELETE` has answered. */
  owned: boolean
}

/** A rule's event as `GET recording` answers it (`chatRecording.ts`). */
type RuleRecord = Extract<
  RecordingEvent,
  { type: 'rule-matched' | 'rule-settled' }
>

/** What `GET recording` answers. */
interface RecordingPage<Event> {
  events: Event[]
  lastEvent: number
  /** The oldest event number the recording still holds. */
  firstEvent: number
}

/**
 * A relay over the stack's control. `actors` names everyone a control may
 * fault. A stack with no control, or whose fault server has no request rules,
 * blocks the scenario.
 */
export function chatFaultRelay(
  control: Pick<StackControl, 'call'> | undefined,
  actors: Record<string, RelayActor>
): ChatFaultRelay {
  if (control == null) throw new BlockedError('the stack has no control routes')
  const gates = new Map<string, Gate>()
  // The recording's newest event before the first gate: every event of a
  // gate is numbered above it.
  let since: number | undefined

  const recordingRoute = (type: string, after: number): string =>
    `recording?type=${type}&after=${after}`
  const recording = async <Event>(
    type: string,
    after: number
  ): Promise<RecordingPage<Event>> =>
    (await control.call(
      'GET',
      recordingRoute(type, after)
    )) as RecordingPage<Event>

  const install = async (args: string[]): Promise<void> => {
    if (args.length !== 3 && args.length !== 4)
      throw new Error(
        `a relay control is [actor, action, gateId, delay?] or ['clear'], not ${args.length} arguments`
      )
    const [name, action, gateId, delay] = args
    const actor = Object.hasOwn(actors, name) ? actors[name] : undefined
    if (actor == null) throw new Error(`unknown relay actor "${name}"`)
    if (!GATE_ID.test(gateId))
      throw new Error(
        `the relay gateId "${gateId}" is not 1–120 of [a-zA-Z0-9_-]`
      )
    if (gates.has(gateId))
      throw new Error(`the relay gateId "${gateId}" was already used`)
    const delayMs =
      delay == null
        ? 0
        : delay === UNTIL_CLEAR
          ? UNTIL_CLEAR
          : delay.trim() === ''
            ? NaN
            : Number(delay)
    const { rule, times, mode } = relayRule(actor, action, delayMs)
    if (since == null) {
      // Asks for nothing above the newest event: only the numbers.
      const route = recordingRoute('rule-matched', Number.MAX_SAFE_INTEGER)
      try {
        since = (
          (await control.call('GET', route)) as RecordingPage<RuleRecord>
        ).lastEvent
      } catch (error) {
        if (answered(error, 'GET', route, 404))
          throw new BlockedError("the stack's fault server has no recording")
        throw error
      }
    }
    let reply: { rule: { id: string } }
    try {
      reply = await control.call('PUT', 'rules', rule)
    } catch (error) {
      if (answered(error, 'PUT', 'rules', 404))
        throw new BlockedError("the stack's fault server has no request rules")
      throw error
    }
    gates.set(gateId, {
      ruleId: reply.rule.id,
      class: rule.class,
      times,
      mode,
      owned: true
    })
  }

  const clear = async (): Promise<void> => {
    let failure: { error: unknown } | undefined
    for (const gate of gates.values()) {
      if (!gate.owned) continue
      const route = `rules/${gate.ruleId}`
      try {
        await control.call('DELETE', route)
        gate.owned = false
      } catch (error) {
        if (answered(error, 'DELETE', route, 404)) gate.owned = false
        else failure ??= { error }
      }
    }
    if (failure != null) throw failure.error
  }

  /**
   * The rule events of `type` since the first gate. A recording that no
   * longer holds the first of them fails: counts read from what is left
   * would be wrong.
   */
  const events = async (type: RuleRecord['type']): Promise<RuleRecord[]> => {
    if (since == null) return []
    const page = await recording<RuleRecord>(type, since)
    if (page.firstEvent > since + 1)
      throw new Error(
        `the fault server's recording no longer holds events ${since + 1}–${page.firstEvent - 1}, from the relay's first gate on: its audit would miss them`
      )
    return page.events
  }

  return {
    control: async args => {
      if (args.length === 1 && args[0] === 'clear') await clear()
      else await install(args)
    },
    audit: async () => {
      const byRule = new Map<string, { gateId: string; gate: Gate }>()
      for (const [gateId, gate] of gates)
        byRule.set(gate.ruleId, { gateId, gate })
      const mine = [
        ...(await events('rule-matched')),
        ...(await events('rule-settled'))
      ]
        .filter(row => byRule.has(row.ruleId))
        .sort((a, b) => a.event - b.event)
      const matched = new Map<string, number>()
      return mine.map((row): RelayAudit => {
        const { gateId, gate } = byRule.get(row.ruleId)!
        const stackAt = new Date(row.at).toISOString()
        if (row.type === 'rule-matched') {
          const count = (matched.get(row.ruleId) ?? 0) + 1
          matched.set(row.ruleId, count)
          return {
            gateId,
            remaining: gate.times - count,
            stackAt,
            method: row.method,
            mode: gate.mode
          }
        }
        const remaining = gate.times - (matched.get(row.ruleId) ?? 0)
        return row.outcome === 'closed'
          ? { gateId, remaining, stackAt, event: 'closed', outcome: 'closed' }
          : {
              gateId,
              remaining,
              stackAt,
              event: 'delay-released',
              outcome: row.outcome
            }
      })
    },
    held: async gateId => {
      const gate = gates.get(gateId)
      if (gate?.owned !== true) return false
      const { rules } = (await control.call('GET', 'rules')) as {
        rules: Array<{ id: string; held: number }>
      }
      const rule = rules.find(row => row.id === gate.ruleId)
      return rule != null && rule.held > 0
    },
    lookupFailures: async () => {
      if (since == null) return []
      const { events: failures } = await recording<
        Extract<RecordingEvent, { type: 'person-lookup-failed' }>
      >('person-lookup-failed', since)
      return failures.map(row => `event ${row.event}: ${row.reason}`)
    }
  }
}
