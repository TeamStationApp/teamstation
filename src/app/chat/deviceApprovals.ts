import type { ChatPendingLink } from '../../common/api'
import type { GameSocket } from '../../common/gameSocket'
import { lstrings } from '../locales/strings'
import {
  approveLink,
  type ChatSetup,
  readApprovalKeys,
  reasonOf
} from './engine/links'

/** The page's history events, where the app runs in a browser (the phone has no window). */
interface PageEvents {
  addEventListener?: (
    type: 'pagehide' | 'pageshow',
    listener: () => void
  ) => void
  removeEventListener?: (
    type: 'pagehide' | 'pageshow',
    listener: () => void
  ) => void
}

const pageWindow = (): PageEvents | undefined =>
  (globalThis as { window?: PageEvents }).window

export interface ApprovalState {
  links: ChatPendingLink[]
  /** This device can approve: a linked key record was read. */
  ready: boolean
  /** A read for this account has finished, successfully or not. */
  settled: boolean
  /** The request being answered. */
  busy?: string
  /** The device key it is answered for. */
  busyKey?: string
  /** The last decision that failed, shown only on that request. */
  error?: string
  errorFor?: string
  /** The last read that failed. A later successful read clears it. */
  readError?: string
  revision: number
  dismissed: ReadonlySet<string>
}

export const EMPTY_APPROVAL_STATE: ApprovalState = {
  links: [],
  ready: false,
  settled: false,
  revision: 0,
  dismissed: new Set()
}

/** The hold tests of the whole shell use: see `setApprovalHoldForTests`. */
let holdForTests: number | undefined

/**
 * Sets the web hold for tests that mount the whole app to test something
 * else; `undefined` puts the real one back.
 */
export function setApprovalHoldForTests(ms: number | undefined): void {
  holdForTests = ms
}

/** How long a web shell waits before its first background key read. */
export function approvalHoldMs(
  platform: 'web' | 'ios' | 'android' | undefined,
  override?: number
): number {
  if (override != null) return override
  if (holdForTests != null) return holdForTests
  return platform === 'web' ? 2000 : 0
}

/** One account-owned decision queue for the shell, inbox and device list. */
export class DeviceApprovals {
  private state: ApprovalState = EMPTY_APPROVAL_STATE
  private readonly listeners = new Set<() => void>()
  private active = false
  private lifetime = 0
  private refreshing?: Promise<void>
  /** A refresh arrived while one was already reading. One more read follows it. */
  private followUp = false
  private projection?: string
  private working = false
  private unsubscribe?: () => void
  private holdTimer?: ReturnType<typeof setTimeout>
  /** The first background read waits for the hold timer, not the clock. */
  private holding = false
  private holdCancelled = false
  private readonly holdMs: number
  private readonly onPageHide = (): void => {
    this.cancelHold()
  }

  /** A restored page, including one kept in the back-forward cache. */
  private readonly onPageShow = (): void => {
    if (!this.active || !this.holdCancelled) return
    this.releaseHold()
    this.refresh().catch(() => undefined)
  }

  constructor(
    private readonly setup: ChatSetup,
    private readonly socket?: Pick<GameSocket, 'onChat'>,
    holdMs?: number
  ) {
    this.holdMs = approvalHoldMs(setup.device.platform, holdMs)
  }

  private cancelHold(): void {
    this.holdCancelled = true
    this.clearHoldTimer()
  }

  /** Reads may start: the hold ran out, the page came back, or someone decided. */
  private releaseHold(): void {
    this.holding = false
    this.holdCancelled = false
    this.clearHoldTimer()
  }

  private clearHoldTimer(): void {
    if (this.holdTimer != null) clearTimeout(this.holdTimer)
    this.holdTimer = undefined
  }

  snapshot = (): ApprovalState => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private publish(patch: Partial<ApprovalState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  start(): void {
    if (this.active) return
    this.active = true
    this.holdCancelled = false
    this.holding = this.holdMs > 0
    pageWindow()?.addEventListener?.('pagehide', this.onPageHide)
    pageWindow()?.addEventListener?.('pageshow', this.onPageShow)
    try {
      this.unsubscribe = this.socket?.onChat(event => {
        if (
          event.type === 'resync' ||
          (event.type === 'chatUser' && event.kind !== 'preferences')
        )
          this.refresh().catch(() => undefined)
      })
    } catch {
      // With no socket, the bell's notices still read it again (`refresh`).
    }
    if (this.holdMs === 0) this.refresh().catch(() => undefined)
    else {
      this.holdTimer = setTimeout(() => {
        this.releaseHold()
        this.refresh().catch(() => undefined)
      }, this.holdMs)
    }
  }

  stop(): void {
    pageWindow()?.removeEventListener?.('pagehide', this.onPageHide)
    pageWindow()?.removeEventListener?.('pageshow', this.onPageShow)
    this.cancelHold()
    this.active = false
    this.lifetime++
    this.followUp = false
    this.refreshing = undefined
    this.projection = undefined
    this.unsubscribe?.()
    this.publish(EMPTY_APPROVAL_STATE)
  }

  refresh = async (): Promise<void> => {
    if (!this.active || this.holdCancelled || this.holding) return
    if (this.refreshing != null) {
      this.followUp = true
      await this.refreshing
      return
    }
    const run = (async () => {
      do {
        this.followUp = false
        await this.readOnce()
      } while (this.followUp && this.active)
    })().finally(() => {
      if (this.refreshing === run) this.refreshing = undefined
    })
    this.refreshing = run
    await run
  }

  private async readOnce(): Promise<void> {
    const lifetime = this.lifetime
    const current = (): boolean =>
      this.active &&
      lifetime === this.lifetime &&
      this.setup.current?.() !== false
    try {
      const record = await readApprovalKeys({ ...this.setup, current })
      if (!current()) return
      const own = record?.deviceId
      const links = await this.setup.client.chatLinks()
      if (!current()) return
      // Include our own request: its expiry must refresh Notifications too.
      // Identical polls must not restart slower reads in the inbox or detail.
      const projection = JSON.stringify([own, links])
      const same = projection === this.projection
      if (same && this.state.settled && this.state.readError == null) return
      this.projection = projection
      this.publish({
        ...(same
          ? {}
          : {
              links: links.filter(link => link.newDevice.id !== own),
              revision: this.state.revision + 1
            }),
        ready: own != null,
        settled: true,
        readError: undefined
      })
    } catch (error) {
      if (!current()) return
      this.publish({
        settled: true,
        readError:
          error instanceof Error
            ? error.message
            : 'Chat devices could not be loaded.'
      })
    }
  }

  dismiss(id: string): void {
    const clear = this.state.errorFor === id
    this.publish({
      dismissed: new Set([...this.state.dismissed, id]),
      ...(clear ? { error: undefined, errorFor: undefined } : {})
    })
  }

  /**
   * Approves or declines a request, and answers whether the server took it:
   * false when it was already answered or had expired, when another decision
   * is out, or once stopped. Rejects when the decision fails.
   *
   * `shownKey` is the device key the request is drawn with.
   */
  decide = async (
    id: string,
    decision: 'approve' | 'decline',
    shownKey?: string
  ): Promise<boolean> => {
    if (!this.active || this.working) return false
    this.releaseHold()
    this.working = true
    const lifetime = this.lifetime
    const current = (): boolean =>
      this.active &&
      lifetime === this.lifetime &&
      this.setup.current?.() !== false
    this.publish({
      busy: id,
      busyKey: shownKey,
      error: undefined,
      errorFor: undefined
    })
    try {
      const record = await readApprovalKeys({ ...this.setup, current })
      if (!current()) return false
      if (record == null)
        throw new Error('Open this request on an approved chat device.')
      const links = await this.setup.client.chatLinks()
      if (!current()) return false
      const link = links.find(
        link => link.id === id && link.newDevice.id !== record.deviceId
      )
      if (link == null) return false
      if (decision === 'approve') {
        if (link.newDevice.boxPublicKey !== shownKey)
          throw new Error(lstrings.chat_approval_code_changed)
        await approveLink(this.setup, record, link)
      } else await this.setup.client.declineChatLink(id)
      return true
    } catch (error) {
      if (!current()) return false
      if (
        !['linkApproved', 'linkDeclined', 'linkExpired'].includes(
          reasonOf(error) ?? ''
        )
      ) {
        this.publish({
          error:
            error instanceof Error
              ? error.message
              : 'That did not work. Try again.',
          errorFor: id
        })
        throw error
      }
      return false
    } finally {
      this.working = false
      if (current()) {
        // A read started before the decision cannot be its final refresh.
        await this.refreshing?.catch(() => undefined)
        if (current()) {
          await this.refresh().catch(() => undefined)
          if (current()) this.publish({ busy: undefined, busyKey: undefined })
        }
      }
    }
  }
}
