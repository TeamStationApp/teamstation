import { BlockedError, HarnessError } from '../../core/result'
import type { StackControl } from '../../core/spec'
import type { RuleSpec } from '../../faults/requestRules'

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
  /** `[actor, action, gateId, delay?]` installs one rule; `['clear']` deletes the relay's rules. */
  control: (args: string[]) => Promise<void>
  /** The relay's own rows, in the recording's event order. */
  audit: () => Promise<RelayAudit[]>
  /** Whether the gate's rule holds a request right now. */
  held: (gateId: string) => Promise<boolean>
}

/** The `RuleSpec` the relay sends to `PUT rules`: only the classes and actions it uses. */
export interface RuleBody extends RuleSpec {
  person: string
  conversation: string
  class: 'send' | 'history-page' | 'epochs' | 'epoch-post'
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

/** One legacy action and delay as the rule it installs, or an `Error` naming what is wrong. */
export function relayRule(
  actor: RelayActor,
  action: string,
  delayMs: number
): { rule: RuleBody; times: number; mode: Mode } {
  const spec = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined
  if (spec == null) throw new Error(`unknown relay action "${action}"`)
  if (!USER_ID.test(actor.userId))
    throw new Error(`the relay actor's userId is not a user id`)
  if (!CONVERSATION_ID.test(actor.conversationId))
    throw new Error(`the relay actor's conversationId is not a conversation id`)
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS)
    throw new Error(
      `the relay delay must be an integer from 0 to ${MAX_DELAY_MS} ms`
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
    conversation: actor.conversationId,
    class: spec.class,
    action: verb,
    times
  }
  if (delayMs > 0) rule.holdMs = delayMs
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

/**
 * A recording event of a rule: the fault server's `RuleEvent` (`rule`, `at`
 * in ms, `outcome` `dropped` for a client gone first), numbered by the
 * recording (`event`). `ruleId`, `method` and `closed` are read too.
 */
interface RecordingEvent {
  event?: number
  at: string | number
  type: string
  rule?: string
  ruleId?: string
  method?: string
  outcome?: string
}

/** Each class's method, for a match event that names none. */
const CLASS_METHOD: Record<RuleBody['class'], string> = {
  send: 'POST',
  'history-page': 'GET',
  epochs: 'GET',
  'epoch-post': 'POST'
}

/** Recording order: the event number, else the stack's clock. */
const order = (row: RecordingEvent): number =>
  row.event ?? (typeof row.at === 'number' ? row.at : Date.parse(row.at))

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
      delay == null ? 0 : delay.trim() === '' ? NaN : Number(delay)
    const { rule, times, mode } = relayRule(actor, action, delayMs)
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

  const events = async (type: string): Promise<RecordingEvent[]> =>
    (
      (await control.call('GET', `recording?type=${type}`)) as {
        events: RecordingEvent[]
      }
    ).events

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
        .map(row => ({ row, id: row.ruleId ?? row.rule }))
        .filter(({ id }) => id != null && byRule.has(id))
        .sort((a, b) => order(a.row) - order(b.row))
      const matched = new Map<string, number>()
      return mine.map(({ row, id }) => {
        const ruleId = id!
        const { gateId, gate } = byRule.get(ruleId)!
        const stackAt =
          typeof row.at === 'number'
            ? new Date(row.at).toISOString()
            : String(row.at)
        if (row.type === 'rule-matched') {
          const count = (matched.get(ruleId) ?? 0) + 1
          matched.set(ruleId, count)
          return {
            gateId,
            remaining: gate.times - count,
            stackAt,
            method: row.method ?? CLASS_METHOD[gate.class],
            mode: gate.mode
          }
        }
        const remaining = gate.times - (matched.get(ruleId) ?? 0)
        return row.outcome === 'closed' || row.outcome === 'dropped'
          ? { gateId, remaining, stackAt, event: 'closed', outcome: 'closed' }
          : {
              gateId,
              remaining,
              stackAt,
              event: 'delay-released',
              outcome: row.outcome as 'forwarded' | 'failed'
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
    }
  }
}
