import { literal, script, type Web } from './web'

/**
 * A stand-in, in the page, for an API that fails, answers something else,
 * or never answers, which the legacy modules made by intercepting the
 * browser's requests. `STAND_IN` goes in `ctx.browser(size, { beforeLoad })`
 * and wraps the page's `fetch` before any page script runs. What it does is
 * in the tab's session storage, so it holds across reloads and history,
 * and a scenario sets it through maestro-d (`standIn`). It counts every
 * request a rule matches, answered or passed on.
 */

export interface StandInRule {
  /** Counted under this name. */
  name: string
  method?: string
  /** A part of the request's path and query. */
  path: string
  /** Answer with this status and JSON body instead of the API. */
  answer?: { status: number; body: unknown }
  /** Never answer, as a request still loading. */
  hold?: boolean
}

export const STAND_IN_KEY = 'e2e-stand-in'

export const STAND_IN = `(() => {
  const KEY = ${literal(STAND_IN_KEY)}
  const read = () => {
    try {
      const held = JSON.parse(sessionStorage.getItem(KEY) || 'null')
      return held && Array.isArray(held.rules) ? held : { rules: [], seen: {} }
    } catch (error) {
      return { rules: [], seen: {} }
    }
  }
  const real = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = String(input && input.url ? input.url : input)
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
    const state = read()
    const rule = state.rules.find(r => url.includes(r.path) && (!r.method || r.method.toUpperCase() === method))
    if (!rule) return real(input, init)
    state.seen[rule.name] = (state.seen[rule.name] || 0) + 1
    sessionStorage.setItem(KEY, JSON.stringify(state))
    if (rule.hold) return new Promise(() => {})
    if (!rule.answer) return real(input, init)
    return Promise.resolve(new Response(JSON.stringify(rule.answer.body), {
      status: rule.answer.status,
      headers: { 'content-type': 'application/json' }
    }))
  }
})()`

/** Replaces the stand-in's rules, keeping what it has counted. */
export async function standIn(web: Web, rules: StandInRule[]): Promise<void> {
  await script(
    web,
    `const key = ${literal(STAND_IN_KEY)}
    let held = null
    try { held = JSON.parse(sessionStorage.getItem(key) || 'null') } catch (error) { held = null }
    const seen = held && held.seen ? held.seen : {}
    sessionStorage.setItem(key, JSON.stringify({ rules: ${literal(rules)}, seen }))`
  )
}

/** How many requests the rule named `name` has matched in this tab. */
export async function standInSeen(web: Web, name: string): Promise<number> {
  const text = await web.page.evaluate(
    (key: string) => sessionStorage.getItem(key),
    STAND_IN_KEY
  )
  const held = JSON.parse(text ?? 'null') as {
    seen?: Record<string, number>
  } | null
  return Number(held?.seen?.[name] ?? 0)
}

/** A JSON error answer, as the API words its own. */
export function failure(
  status: number,
  message: string
): StandInRule['answer'] {
  return { status, body: { code: 'internal', message } }
}
