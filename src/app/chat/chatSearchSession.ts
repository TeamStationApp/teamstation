export interface SearchJump {
  conversationId: string
  messageId: string
  token: number
}

interface SearchState {
  open: boolean
  query: string
  jump?: SearchJump
}

/** Shared by all the chat route scenes for one signed-in engine. */
export class ChatSearchSession {
  private state: SearchState = { open: false, query: '' }
  private readonly listeners = new Set<() => void>()
  private token = 0
  private consumed = 0

  snapshot = (): SearchState => this.state
  subscribe = (changed: () => void): (() => void) => {
    this.listeners.add(changed)
    return () => {
      this.listeners.delete(changed)
    }
  }

  private update(state: SearchState): void {
    this.state = state
    for (const changed of this.listeners) changed()
  }

  open = (): void => {
    if (!this.state.open) this.update({ open: true, query: '' })
  }

  close = (): void => {
    this.update({ open: false, query: '' })
  }

  /** Retire an outgoing account's scene subscriptions before clearing its state. */
  retire(): void {
    this.listeners.clear()
    this.close()
  }

  query = (query: string): void => {
    if (query !== this.state.query) this.update({ ...this.state, query })
  }

  pick(conversationId: string, messageId?: string): void {
    const jump =
      messageId == null
        ? undefined
        : { conversationId, messageId, token: ++this.token }
    this.update({ ...this.state, jump })
  }

  cancel(jump: SearchJump): void {
    if (this.state.jump === jump)
      this.update({ ...this.state, jump: undefined })
  }

  take(jump: SearchJump): boolean {
    if (this.state.jump !== jump || this.consumed === jump.token) return false
    this.consumed = jump.token
    return true
  }
}
