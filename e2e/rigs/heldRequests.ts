import type { Web } from '../core/webReads'
import { scriptLiteral } from './pageScript'

/**
 * Requests of the page a scenario holds, refuses or answers otherwise, where
 * Mason has no step that does (mason#78). A script run before the page's own
 * puts itself in front of `window.fetch`, which every API request of the app
 * goes through: a held request has not left the page, and one let go is the
 * page's own, sent as it was. What the page loads any other way (a
 * stylesheet, an image, a socket) passes it by: the stack's `delay` control
 * holds those.
 *
 * The app takes `fetch` as it starts, so the script has to be there first:
 * give `HELD_REQUESTS` as the browser's `beforeLoad`, or call
 * `watchRequests` before the page a hold is for is opened.
 */

/** Which requests a hold or a change is for. */
export interface RequestMatch {
  /** The whole address, `*` standing for any run of characters; any one of them, of several. */
  url: string | string[]
  /** Any method when left out. */
  method?: string
  /** Addresses that `url` fits and this fits too are let by. */
  except?: string
}

/** A hold, or a change, as the page keeps it. */
interface Rule extends RequestMatch {
  id: string
  /** Set on a rule that changes answers in place of holding requests. */
  fields?: Record<string, unknown>
  /** Makes those fields of the body answered, in place of `fields`. */
  make?: (answered: Record<string, unknown>) => Record<string, unknown>
  /** Set on a rule that keeps an answer back in place of a request. */
  answers?: true
  /** Query parameters taken off the request of a rule that changes answers. */
  drop?: string[]
  /** How many requests it takes; every one when left out. */
  times?: number
}

/** What `window.e2eRequests` answers of one rule. */
interface RuleState {
  /** Requests held now. */
  held: number
  /** Requests it has taken. */
  taken: number
  /** Taken requests that have been answered in full, or given up. */
  ended: number
}

/** The name the script goes by among the browser's init scripts. */
const NAME = 'held-requests'

/** Plain ES with no helpers, as the page runs it. Only the top page's requests are the app's. */
const SCRIPT = `(function (rules) {
  if (window !== window.top) return
  if (window.e2eRequests) {
    rules.forEach(function (rule) { window.e2eRequests.add(rule) })
    return
  }
  var real = window.fetch.bind(window)
  var states = {}
  var stateOf = function (id) {
    return states[id] || (states[id] = { held: [], taken: 0, ended: 0 })
  }
  var fits = function (pattern, address) {
    var parts = pattern.split('*').map(function (part) {
      return part.replace(/[.*+?^$\\{\\}()|[\\]\\\\]/g, '\\\\$&')
    })
    return new RegExp('^' + parts.join('.*') + '$').test(address)
  }
  var changed = function (rule, state, input, init, address) {
    var asked = new URL(address)
    ;(rule.drop || []).forEach(function (name) { asked.searchParams.delete(name) })
    var given = Object.assign({}, init, { cache: 'no-store' })
    var request = typeof input === 'object' && !(input instanceof URL)
      ? new Request(new Request(asked.href, input), given)
      : new Request(asked.href, given)
    return real(request).then(function (response) {
      if (response.status !== 200) return response
      return response.json().then(function (body) {
        return new Response(JSON.stringify(Object.assign({}, body, rule.make ? rule.make(body) : rule.fields)), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      })
    }).finally(function () { state.ended += 1 })
  }
  // The first answer that brings a newer version waits, once asked to.
  var kept = function (state, asked) {
    return asked.then(function (response) {
      if (response.status !== 200) return response
      return response.clone().json().then(function (body) {
        if (!(body.version > (state.version || 0))) return response
        state.version = body.version
        if (!state.catching) return response
        state.catching = false
        return new Promise(function (resolve) {
          state.held.push(function () { resolve(response) })
        })
      }, function () { return response })
    }).finally(function () { state.ended += 1 })
  }
  window.e2eRequests = {
    rules: rules,
    add: function (rule) {
      this.remove(rule.id)
      this.rules.push(rule)
    },
    remove: function (id) {
      this.rules = this.rules.filter(function (rule) { return rule.id !== id })
    },
    state: function (id) {
      var state = stateOf(id)
      return { held: state.held.length, taken: state.taken, ended: state.ended }
    },
    catchNext: function (id) { stateOf(id).catching = true },
    settleOn: function (id, event) {
      var requests = this
      document.addEventListener(event, function () { requests.settle(id) }, { capture: true, once: true })
    },
    settle: function (id, refusal) {
      stateOf(id).held.splice(0).forEach(function (go) { go(refusal) })
    }
  }
  window.fetch = function (input, init) {
    var request = typeof input === 'object' && !(input instanceof URL) ? input : null
    var address = new URL(request ? request.url : String(input), location.href).href
    var method = ((init && init.method) || (request && request.method) || 'GET').toUpperCase()
    var rule = window.e2eRequests.rules.find(function (one) {
      return (!one.method || one.method === method) &&
        (one.times === undefined || stateOf(one.id).taken < one.times) &&
        [].concat(one.url).some(function (url) { return fits(url, address) }) && !(one.except && fits(one.except, address))
    })
    if (!rule) return real(input, init)
    var state = stateOf(rule.id)
    state.taken += 1
    if (rule.answers) return kept(state, real(input, init))
    if (rule.fields) return changed(rule, state, input, init, address)
    var signal = (init && init.signal) || (request && request.signal)
    return new Promise(function (resolve, reject) {
      var givenUp = function () {
        state.held = state.held.filter(function (one) { return one !== go })
        state.ended += 1
        reject(signal.reason)
      }
      var go = function (refusal) {
        if (signal) signal.removeEventListener('abort', givenUp)
        if (refusal) {
          state.ended += 1
          resolve(new Response(JSON.stringify(refusal.body), {
            status: refusal.status,
            headers: { 'content-type': 'application/json' }
          }))
          return
        }
        var end = function () { state.ended += 1 }
        real(input, init).then(function (response) {
          // Answered in full once its body has come, as the page reads its own.
          response.clone().arrayBuffer().then(end, end)
          resolve(response)
        }, function (error) {
          end()
          reject(error)
        })
      }
      if (signal && signal.aborted) {
        givenUp()
        return
      }
      if (signal) signal.addEventListener('abort', givenUp, { once: true })
      state.held.push(go)
    })
  }
})`

/** The script, its rules in force from the page's first request on. */
function source(rules: Rule[]): string {
  return `${SCRIPT}(${scriptLiteral(rules)})`
}

/** The script to give a browser as its `beforeLoad`, for holds made on the page as it stands. */
export const HELD_REQUESTS = source([])

/** Has every page `web` opens from now on be one whose requests can be held. */
export async function watchRequests(web: Web): Promise<void> {
  await web.m.command('addInitScript', { name: NAME, script: HELD_REQUESTS })
}

/** The page's own record of one rule. */
async function stateOf(web: Web, id: string): Promise<RuleState> {
  return await web.web.evaluate((rule: string) => {
    const requests = (window as any).e2eRequests
    if (requests === undefined)
      throw new Error(
        'this page opened without HELD_REQUESTS: its requests cannot be held'
      )
    return requests.state(rule)
  }, id)
}

/** Puts a rule in force on the page as it stands. */
async function add(web: Web, rule: Rule): Promise<void> {
  await stateOf(web, rule.id)
  await web.web.evaluate((one: Rule) => {
    ;(window as any).e2eRequests.add(one)
  }, rule)
}

/** Lets go of what a rule holds, or refuses it with `refusal`. */
async function settle(
  web: Web,
  id: string,
  refusal?: { status: number; body: unknown }
): Promise<void> {
  await web.web.evaluate(
    (rule: string, answer: { status: number; body: unknown } | null) => {
      ;(window as any).e2eRequests.settle(rule, answer)
    },
    id,
    refusal ?? null
  )
}

/** Requests a scenario holds. */
export interface Hold {
  /** Waits until `count` requests, one by default, are held. */
  caught: (count?: number) => Promise<void>
  /** Lets what is held go on. Requests made after it are held too, until `stop`. */
  release: () => Promise<void>
  /** Answers what is held as the server's own failure, with a 500. */
  fail: (message: string) => Promise<void>
  /** Waits until each request taken has been answered in full, or given up by the page. */
  ended: () => Promise<void>
  /** Takes the hold off, whatever it holds going on. */
  stop: () => Promise<void>
}

let holds = 0

/**
 * Holds every request `match` fits. With `from: 'nextPage'` the hold is in
 * force from the first request of the next page opened, and not on this one.
 */
export async function holdRequests(
  web: Web,
  match: RequestMatch & { times?: number },
  from: 'now' | 'nextPage' = 'now'
): Promise<Hold> {
  holds += 1
  const rule: Rule = { ...match, id: `hold-${holds}` }
  if (from === 'nextPage')
    await web.m.command('addInitScript', { name: NAME, script: source([rule]) })
  else await add(web, rule)
  const remove = async (): Promise<void> => {
    if (from === 'nextPage') await watchRequests(web)
    await web.web.evaluate((id: string) => {
      const requests = (window as any).e2eRequests
      if (requests !== undefined) requests.remove(id)
    }, rule.id)
  }
  return {
    caught: async (count = 1) => {
      await web.web.waitFor(
        (id: string, wanted: number) => {
          const requests = (window as any).e2eRequests
          return requests !== undefined && requests.state(id).held >= wanted
        },
        { timeout: 20000 },
        rule.id,
        count
      )
    },
    release: async () => {
      await settle(web, rule.id)
    },
    fail: async message => {
      await settle(web, rule.id, {
        status: 500,
        body: { error: { code: 'internal', message } }
      })
    },
    ended: async () => {
      await web.web.waitFor(
        (id: string) => {
          const { taken, ended } = (window as any).e2eRequests.state(id)
          return taken > 0 && ended === taken
        },
        { timeout: 20000 },
        rule.id
      )
    },
    stop: async () => {
      await remove()
      await settle(web, rule.id)
    }
  }
}

/** The next answer with a newer version, which a scenario holds. */
export interface AnswerHold {
  /** Has the next answer that brings another version wait. */
  catch: () => Promise<void>
  /** Waits until one does. */
  caught: () => Promise<void>
  release: () => Promise<void>
  /**
   * Has the page itself let it go as it hears `event`, for a change that has to
   * meet an input: two steps of Mason's are never a set time apart.
   */
  releaseOn: (event: 'keydown' | 'pointerdown') => Promise<void>
  /** What a script run in the page says to let it go. */
  releasing: string
  stop: () => Promise<void>
}

/**
 * Keeps an answer from the page's reads that `match` fits, so that a change
 * made in the meantime reaches the page when a check is ready for it. The
 * read has been sent and answered: only the page is not told.
 */
export async function holdAnswer(
  web: Web,
  match: RequestMatch
): Promise<AnswerHold> {
  holds += 1
  const rule: Rule = { ...match, id: `answer-${holds}`, answers: true }
  await add(web, rule)
  return {
    catch: async () => {
      await web.web.evaluate((id: string) => {
        ;(window as any).e2eRequests.catchNext(id)
      }, rule.id)
    },
    caught: async () => {
      await web.web.waitFor(
        (id: string) => (window as any).e2eRequests.state(id).held > 0,
        { timeout: 20000 },
        rule.id
      )
    },
    release: async () => {
      await settle(web, rule.id)
    },
    releaseOn: async event => {
      await web.web.evaluate(
        (id: string, heard: string) => {
          ;(window as any).e2eRequests.settleOn(id, heard)
        },
        rule.id,
        event
      )
    },
    releasing: `window.e2eRequests.settle(${scriptLiteral(rule.id)})`,
    stop: async () => {
      await web.web.evaluate((id: string) => {
        ;(window as any).e2eRequests.remove(id)
      }, rule.id)
      await settle(web, rule.id)
    }
  }
}

/** Fields to answer with, or what makes them of the body answered: it runs in the page, so it reads nothing around it. */
export type ChangedFields =
  | Record<string, unknown>
  | ((answered: Record<string, unknown>) => Record<string, unknown>)

/**
 * Merges fields into the JSON the page's reads that `match` fits are
 * answered with: `set` gives them, from the next read on, or a function that
 * makes them, so one can come in the very answer that brings another change.
 * `drop` names query parameters taken off each read, such as the one that asks
 * only for what has changed.
 */
export async function changeAnswers(
  web: Web,
  match: RequestMatch,
  drop: string[] = []
): Promise<{
  set: (fields: ChangedFields) => Promise<void>
  stop: () => Promise<void>
}> {
  holds += 1
  const rule: Rule = { ...match, id: `change-${holds}`, drop, fields: {} }
  await add(web, rule)
  return {
    set: async fields => {
      if (typeof fields !== 'function') {
        await add(web, { ...rule, fields })
        return
      }
      // As source: the page's own policy lets no script make a function of text.
      await web.m.evalBrowserScript({
        script: `window.e2eRequests.add(Object.assign(${scriptLiteral(rule)}, { make: ${fields.toString()} }))`
      })
    },
    stop: async () => {
      await web.web.evaluate((id: string) => {
        ;(window as any).e2eRequests.remove(id)
      }, rule.id)
    }
  }
}
