/** The part of a keyboard event the app reads. */
export interface KeyboardFrame {
  endCoordinates: { screenY: number; width: number; height: number }
}

type Handler = (event: KeyboardFrame) => void

/**
 * Stands in for `Keyboard.addListener`. As in React Native, any number of
 * listeners hold one event, and each removes only itself.
 */
export class KeyboardListeners {
  private readonly handlers = new Map<string, Set<Handler>>()

  readonly add = (name: string, handler: Handler): { remove: () => void } => {
    const held = this.handlers.get(name) ?? new Set<Handler>()
    held.add(handler)
    this.handlers.set(name, held)
    return {
      remove: () => {
        held.delete(handler)
      }
    }
  }

  /** Tells every listener of `name`; undefined while it has none. */
  get(name: string): Handler | undefined {
    const held = this.handlers.get(name)
    if (held == null || held.size === 0) return undefined
    return event => {
      for (const handler of [...held]) handler(event)
    }
  }
}
