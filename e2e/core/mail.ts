import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import {
  splitMailbox,
  testAddress
} from '../../src/server/dev/fixtures/address'
import { BlockedError, HarnessError } from './result'
import type { HandedSettings } from './settings'
import { noteShortfall, SHORTFALL } from './shortfalls'

/**
 * Reading what a test really sent. Every search is targeted and bounded in time, and it
 * opens only a message that search identified. Nothing it reads goes to the run
 * directory, because a code or a link signs somebody in.
 */
export interface MailMessage {
  id: string
  subject: string
  date: Date
}

export type GogRunner = (args: string[]) => string

/** A fresh address on the mailbox, as the fixtures make theirs. */
export function testAddressFor(mailbox: string, label: string): string {
  return testAddress(mailbox, `${label}-${randomBytes(4).toString('hex')}`)
}

/** The longest local part an address may have (RFC 5321). */
const LOCAL_PART_MAX = 64

/**
 * A run's `ctx.address`: each call a new `+` address on the mailbox, its
 * label first so it reads, then the run's nonce and the call's count, so a
 * label asked for twice, or by two runs on one stack's mail capture, never
 * gives an address already used. A label too long for the local part is cut.
 * A caller that needs the same address again keeps the one it was given.
 */
export function freshAddresses(
  mailbox: string,
  nonce: string = randomBytes(3).toString('hex')
): (label: string) => string {
  const { local } = splitMailbox(mailbox)
  let made = 0
  return label => {
    made += 1
    const suffix = `-${nonce}-${made}`
    const room = LOCAL_PART_MAX - local.length - 1 - suffix.length
    return testAddress(mailbox, `${label.slice(0, Math.max(0, room))}${suffix}`)
  }
}

export function gogRunner(settings: HandedSettings): GogRunner {
  const { gogEnvFile } = settings
  if (gogEnvFile == null) {
    throw new BlockedError(
      'no mail access: the handed settings have no gogEnvFile (the gogKeyring testing secret)'
    )
  }
  // gog prints its dates in the local zone with no offset, and `parseSearch`
  // reads them as UTC: run it in UTC, after the env file, so they are.
  // gog is not Mason's: the run reports it among its shortfalls.
  return args => {
    noteShortfall(SHORTFALL.gog)
    return execFileSync(
      '/bin/zsh',
      ['-c', 'source "$0"; TZ=UTC exec gog "$@"', gogEnvFile, ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  }
}

/** The `-p` table: id, date (UTC, as `gogRunner` runs it), from and subject, in fixed columns. */
export function parseSearch(output: string): MailMessage[] {
  const lines = output.split('\n').filter(Boolean)
  const header = lines[0] ?? ''
  const fromAt = header.indexOf('FROM')
  const subjectAt = header.indexOf('SUBJECT')
  if (fromAt < 0 || subjectAt < 0) return []
  return lines.slice(1).map(line => ({
    id: line.split(/\s+/)[0],
    date: new Date(line.slice(line.indexOf(' ') + 1, fromAt).trim() + 'Z'),
    subject: line.slice(subjectAt).trim()
  }))
}

export interface WaitForMail {
  run: GogRunner
  mailbox: string
  to: string
  from: string
  /** A message older than this is from another run, however alike it looks. */
  since: number
  timeoutMs?: number
  stepMs?: number
  now?: () => number
}

const THREE_MINUTES = 180000

export async function waitForMail(options: WaitForMail): Promise<MailMessage> {
  const { run, mailbox, to, from, since } = options
  const now = options.now ?? Date.now
  const end = now() + (options.timeoutMs ?? THREE_MINUTES)
  for (;;) {
    const output = run([
      'gmail',
      'search',
      `to:${to} from:${from} newer_than:15m`,
      '-a',
      mailbox,
      '--max',
      '3',
      '-p'
    ])
    const fresh = parseSearch(output).find(
      message => message.date.getTime() >= since - 60000
    )
    if (fresh != null) return fresh
    if (now() >= end) {
      throw new HarnessError(
        `No mail to ${to} after ${Math.round((options.timeoutMs ?? THREE_MINUTES) / 1000)}s: possibly the provider`
      )
    }
    await new Promise(resolve => setTimeout(resolve, options.stepMs ?? 5000))
  }
}

/** The body of a message the search above identified, for this scenario's memory only. */
export function readMail(run: GogRunner, mailbox: string, id: string): string {
  return run(['gmail', 'read', id, '-a', mailbox])
}
