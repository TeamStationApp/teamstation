import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * State a spec's helpers read for the scenario that is running, kept apart
 * for each scenario. The runner imports a spec once and may run several of
 * its scenarios at once in one process, so a module-level `let ctx` would
 * hand one scenario another's context and world.
 *
 * `scenarios` wraps each scenario so it runs with a fresh state from
 * `fresh`, and `state()` is that state anywhere below it, across awaits.
 */
export function scenarioState<C, S>(
  fresh: (ctx: C) => S
): {
  state: () => S
  scenarios: <T extends Record<string, (ctx: C) => Promise<void>>>(
    scenarios: T
  ) => T
} {
  const running = new AsyncLocalStorage<S>()
  return {
    state: () => {
      const found = running.getStore()
      if (found == null) throw new Error('No scenario of this spec is running')
      return found
    },
    scenarios: scenarios =>
      Object.fromEntries(
        Object.entries(scenarios).map(([name, scenario]) => [
          name,
          async (ctx: C) => {
            await running.run(fresh(ctx), async () => {
              await scenario(ctx)
            })
          }
        ])
      ) as typeof scenarios
  }
}

/** An object whose every read and write goes to `target()` at that moment. */
export function liveView<T extends object>(target: () => T): T {
  const view: object = {}
  return new Proxy(view, {
    get: (_view, key) => {
      const on = target()
      const value = Reflect.get(on, key)
      return typeof value === 'function' ? value.bind(on) : value
    },
    set: (_view, key, value) => Reflect.set(target(), key, value),
    has: (_view, key) => Reflect.has(target(), key),
    ownKeys: () => Reflect.ownKeys(target()),
    getOwnPropertyDescriptor: (_view, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(target(), key)
      if (descriptor != null) descriptor.configurable = true
      return descriptor
    }
  }) as T
}
