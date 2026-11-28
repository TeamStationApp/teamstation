import { expect } from 'chai'

import { liveView, scenarioState } from './scenarioState'

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

describe('scenarioState', function () {
  it('keeps each scenario running at once on its own state, across awaits', async function () {
    const { state, scenarios } = scenarioState((ctx: { name: string }) => ({
      ctx,
      seen: [] as string[]
    }))
    const ran: string[] = []
    const wrapped = scenarios({
      a: async ctx => {
        state().seen.push(ctx.name)
        await pause(20)
        ran.push(`${ctx.name}:${state().ctx.name}:${state().seen.join()}`)
      },
      b: async ctx => {
        await pause(5)
        state().seen.push(ctx.name)
        ran.push(`${ctx.name}:${state().ctx.name}:${state().seen.join()}`)
      }
    })
    await Promise.all([wrapped.a({ name: 'one' }), wrapped.b({ name: 'two' })])
    expect(ran.sort()).deep.equals(['one:one:one', 'two:two:two'])
  })

  it('refuses a read with no scenario running', function () {
    const { state } = scenarioState(() => ({}))
    expect(() => state()).throws('No scenario of this spec is running')
  })

  it('passes a failing scenario on', async function () {
    const { scenarios } = scenarioState(() => ({}))
    const wrapped = scenarios({
      fails: async () => {
        throw new Error('the scenario failed')
      }
    })
    let caught: unknown
    try {
      await wrapped.fails()
    } catch (error) {
      caught = error
    }
    expect(String(caught)).contains('the scenario failed')
  })
})

describe('liveView', function () {
  it('reads, writes, lists and binds through to the current target', function () {
    let target: Record<string, any> = {
      count: 1,
      name(this: { count: number }) {
        return `count ${this.count}`
      }
    }
    const view = liveView(() => target)
    expect(view.count).equals(1)
    view.count = 2
    expect(target.count).equals(2)
    const named = view.name
    expect(named()).equals('count 2')
    expect('count' in view).equals(true)
    expect(Object.keys(view)).deep.equals(['count', 'name'])
    target = { count: 9 }
    expect(view.count).equals(9)
    expect({ ...view }).deep.equals({ count: 9 })
  })
})
