import type { ChatMember } from '../../../common/api'
import { isGone } from './context'
import type { ConversationState } from './store'

interface MemberRead {
  state: ConversationState
  status: 'waiting' | 'loading' | 'ready' | 'failed'
  members?: ChatMember[]
}

/** Only member metadata passes through this queue. Search terms and history never do. */
export class SearchMembers {
  private readonly reads = new WeakMap<ConversationState, MemberRead>()
  private readonly waiting: MemberRead[] = []
  private running = 0

  constructor(
    private readonly current: (state: ConversationState) => boolean,
    private readonly fetch: (id: string) => Promise<ChatMember[]>,
    private readonly removed: (state: ConversationState) => void,
    private readonly changed: () => void
  ) {}

  members(state: ConversationState): ChatMember[] | undefined {
    return state.members ?? this.reads.get(state)?.members
  }

  status(state: ConversationState): 'ready' | 'loading' | 'failed' {
    if (this.members(state) != null || state.summary.kind === 'dm')
      return 'ready'
    return this.reads.get(state)?.status === 'failed' ? 'failed' : 'loading'
  }

  /** The next search visit can retry; a late reply cannot republish the retired list. */
  invalidate(state: ConversationState): void {
    this.reads.delete(state)
  }

  prepare(states: Iterable<ConversationState>, retry = false): void {
    for (const state of states) {
      if (!this.current(state) || this.status(state) === 'ready') continue
      const prior = this.reads.get(state)
      if (prior != null && !(retry && prior.status === 'failed')) continue
      const next: MemberRead = { state, status: 'waiting' }
      this.reads.set(state, next)
      this.waiting.push(next)
    }
    this.fill()
  }

  private fill(): void {
    while (this.running < 3) {
      const read = this.waiting.shift()
      if (read == null) return
      if (this.reads.get(read.state) !== read) continue
      if (!this.current(read.state)) {
        this.invalidate(read.state)
        continue
      }
      this.running++
      read.status = 'loading'
      this.load(read).catch(() => undefined)
    }
  }

  private async load(read: MemberRead): Promise<void> {
    try {
      const members = await this.fetch(read.state.summary.id)
      if (this.current(read.state) && this.reads.get(read.state) === read) {
        read.members = members
        read.status = 'ready'
      }
    } catch (error) {
      if (isGone(error)) {
        if (this.current(read.state) && this.reads.get(read.state) === read)
          this.removed(read.state)
      } else read.status = 'failed'
    } finally {
      if (!this.current(read.state) && this.reads.get(read.state) === read)
        this.invalidate(read.state)
      this.running--
      this.fill()
      this.changed()
    }
  }
}
