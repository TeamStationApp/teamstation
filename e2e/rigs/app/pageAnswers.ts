import type { MasonPage } from '../../core/masonPage'

/**
 * What the page does with the server's answers to the requests whose address
 * matches `url`, a regular expression's source. The first rule that matches
 * is the one followed.
 */
export interface AnswerRule {
  url: string
  /**
   * `hold`: the page waits for the answer until the rules change, and then
   * follows the new ones. `refuse`: it reads a 503. `without`: it reads the
   * answer less the items whose `requestId` is `id`.
   */
  how: 'hold' | 'refuse' | 'without'
  id?: string
}

/** Runs in the page: closes over nothing, and uses no `?.` or `??`. */
export function followRules(rules: AnswerRule[]): void {
  const scope = globalThis as any
  const known = scope.__pageAnswers
  if (known !== undefined) {
    known.rules = rules
    for (const changed of known.waiting.splice(0)) changed()
    return
  }
  const state = {
    rules,
    waiting: [] as Array<() => void>,
    refused: new WeakSet<Response>()
  }
  scope.__pageAnswers = state
  const { prototype } = Response
  const real = (name: string): PropertyDescriptor =>
    Object.getOwnPropertyDescriptor(prototype, name)!
  const [status, ok, readText] = [real('status'), real('ok'), real('text')]
  const define = (name: string, get: (this: Response) => unknown): void => {
    Object.defineProperty(prototype, name, { configurable: true, get })
  }
  define('status', function () {
    return state.refused.has(this) ? 503 : status.get!.call(this)
  })
  define('ok', function () {
    return state.refused.has(this) ? false : ok.get!.call(this)
  })
  // With no stream to read, the app reads an answer by its `text`.
  define('body', () => null)
  prototype.text = async function (this: Response): Promise<string> {
    for (;;) {
      const rule = state.rules.find(one => new RegExp(one.url).test(this.url))
      if (rule === undefined) return await readText.value.call(this)
      if (rule.how === 'refuse') {
        state.refused.add(this)
        return ''
      }
      if (rule.how === 'without') {
        const page = JSON.parse(await readText.value.call(this))
        page.items = page.items.filter((one: any) => one.requestId !== rule.id)
        return JSON.stringify(page)
      }
      await new Promise<void>(resolve => {
        state.waiting.push(resolve)
      })
    }
  }
}

/**
 * Has the page of a Mason browser follow `rules` for every answer it reads
 * from here on, in place of the rules before; with none, answers are read as
 * they come. A Mason browser takes a `latency` without slowing anything, and
 * cannot delay a mocked answer. The rules go with the page they were set in.
 */
export async function setAnswers(
  web: MasonPage,
  rules: AnswerRule[]
): Promise<void> {
  await web.evaluate(followRules, rules)
}
