import { writeFileSync } from 'node:fs'
import type { Socket } from 'node:net'

import { expect } from 'chai'
import WebSocket from 'ws'

import { GAME_SOCKET_PROTOCOL } from '../../../../src/common/gameSocket'
import type { FixtureAccount } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { clearSignInLimits, stackSql } from '../../../rigs/coach/coachApp'
import { api, tokenOf } from '../../../rigs/eventWeb'

/**
 * One write of many requests, as a large schedule's publish makes, on a
 * stack of two API workers: the bells of the people who could answer them
 * are told a few times, nobody else's is, and the workers answer the notices
 * together, so the database commits few reads and other requests are
 * answered meanwhile. The requests are written in the stack's database,
 * whose triggers send the notices the API's own writes do. The sockets are
 * opened from this process with the person's session; nothing runs in a
 * browser.
 */

/** A packed league's publish sends this many request notices. */
const REQUESTS = 676
/** Enough of one person's sockets that both workers very likely hold one. */
const ADMIN_SOCKETS = 8
const ASKS = 30
const ASK_EVERY_MS = 500
/** An idle connection reports what it committed within ten seconds. */
const REPORT_MS = 12_000
const SUMMARY = '/me/notifications/summary'

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Bell {
  ws: WebSocket
  /** How many times it was told the bell changed. */
  told: () => number
}

/**
 * A socket of `account`'s that holds their bell. One that does not says why:
 * the close code or the error frame it got, the connection's own error, or
 * how far it came before the server went silent.
 */
async function bellOf(
  ctx: HarnessContext,
  account: FixtureAccount,
  name: string
): Promise<Bell> {
  const origin = ctx.stack.origin.replace(/\/+$/, '').replace(/^http/, 'ws')
  const headers = { authorization: `Bearer ${await tokenOf(ctx, account)}` }
  const startedAt = performance.now()
  const steps: string[] = []
  const step = (what: string): void => {
    steps.push(`${what} at ${Math.round(performance.now() - startedAt)} ms`)
  }
  const ws = new WebSocket(`${origin}/socket`, {
    headers,
    finishRequest: request => {
      request.once('socket', (socket: Socket) => {
        socket.once('connect', () => {
          step(`connected from port ${socket.localPort ?? '?'}`)
        })
        socket.once('secureConnect', () => {
          step('TLS agreed')
        })
      })
      request.end()
    }
  })
  let told = 0
  await new Promise<void>((resolve, reject) => {
    const fail = (why: string): void => {
      clearTimeout(timer)
      const came = steps.length === 0 ? 'never connected' : steps.join(', ')
      reject(new Error(`${name} never held the bell: ${why} (${came})`))
    }
    const timer = setTimeout(() => {
      fail('silence for 15 seconds')
    }, 15_000)
    ws.on('error', error => {
      fail(String(error))
    })
    ws.on('close', (code, reason) => {
      fail(`closed with ${code} ${reason.toString('utf8')}`.trim())
    })
    ws.on('open', () => {
      step('upgraded')
      ws.send(
        JSON.stringify({
          type: 'subscribe',
          topic: 'badge',
          id: 'bell',
          protocol: GAME_SOCKET_PROTOCOL
        })
      )
    })
    ws.on('message', data => {
      const frame = JSON.parse((data as Buffer).toString('utf8')) as {
        type?: string
        topic?: string
        id?: string
      }
      if (frame.type === 'userChanged' && frame.topic === 'badge') told += 1
      if (frame.type === 'subscribed' && frame.id === 'bell') {
        clearTimeout(timer)
        resolve()
      }
      if (frame.type === 'error')
        fail(`answered ${(data as Buffer).toString('utf8')}`)
    })
  })
  return { ws, told: () => told }
}

/** What the stack's database has committed, as its connections reported it. */
async function commits(ctx: HarnessContext): Promise<number> {
  const { rows } = await stackSql(
    ctx,
    `select xact_commit::text as n from pg_stat_database
     where datname = current_database()`
  )
  return Number(rows[0].n)
}

interface Window {
  commits: number
  statuses: number[]
  medianMs: number
  longestMs: number
}

/** Asks as `account` while `work` runs, and counts what the database commits. */
async function watched(
  ctx: HarnessContext,
  account: FixtureAccount,
  work: () => Promise<void>
): Promise<Window> {
  const before = await commits(ctx)
  const [answers] = await Promise.all([
    Promise.all(
      Array.from({ length: ASKS }, async (_, i) => {
        await sleep(i * ASK_EVERY_MS)
        const at = performance.now()
        const { status } = await api(ctx, account, 'GET', SUMMARY)
        return { status, ms: performance.now() - at }
      })
    ),
    work()
  ])
  await sleep(REPORT_MS)
  const times = answers.map(({ ms }) => ms).sort((a, b) => a - b)
  return {
    commits: (await commits(ctx)) - before,
    statuses: answers.map(({ status }) => status),
    medianMs: Math.round(times[Math.floor(times.length / 2)]),
    longestMs: Math.round(times[times.length - 1])
  }
}

export default defineHarness({
  id: 'app-shell/refresh/request-burst',
  title:
    'One write of many requests rings the bells it concerns a few times, and the server stays free',
  kind: 'e2e',
  covers: [
    'src/server/socket/badgePasses.ts',
    'src/server/socket/gameSocket.ts',
    'src/server/socket/userNotices.ts',
    'src/server/notifications/inbox.ts'
  ],
  stack: 'isolated',
  fixtures: ['refresh-notices'],
  exclusive: true,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['socket-drop'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    burst: async ctx => {
      const world = await ctx.fixture('refresh-notices')
      await clearSignInLimits(ctx)
      const { admin, spectator } = world.accounts
      const team = world.ids.teams.split(',')[0]
      const lines: string[] = []
      const bells: Bell[] = []
      try {
        for (let i = 0; i < ADMIN_SOCKETS; i++)
          bells.push(
            await bellOf(ctx, admin, `the administrator's socket ${i + 1}`)
          )
        // On the team, and able to answer none of its requests.
        const member = await bellOf(ctx, spectator, "the plain member's socket")
        bells.push(member)
        const admins = bells.slice(0, ADMIN_SOCKETS)

        const quiet = await watched(ctx, spectator, async () => undefined)
        const before = bells.map(({ told }) => told())
        const burst = await watched(ctx, spectator, async () => {
          const { rowCount } = await stackSql(
            ctx,
            `with sent as (
               insert into group_requests
                 (id, kind, sender_id, sender_scope_type, sender_scope_id,
                  terms, status, sent_at, expires_at, resolved_at)
               select $1 || n, 'participation', $2, 'team', $3,
                      '{}', 'cancelled', now(), now() + interval '1 day', now()
               from generate_series(1, $4::int) n
               returning id
             )
             insert into group_request_sides (request_id, scope_type, scope_id)
             select id, 'team', $3 from sent`,
            [`e2e-${world.nonce}-burst-`, admin.userId, team, REQUESTS]
          )
          expect(rowCount, 'requests written').equals(REQUESTS)
        })
        const heard = admins.map(({ told }, i) => told() - before[i])
        const pending = await api(ctx, admin, 'GET', SUMMARY)
        for (const [name, window] of [
          ['quiet', quiet],
          [`${REQUESTS} requests in one write`, burst]
        ] as const)
          lines.push(
            `$ ${name}: ${window.commits} commits; ${window.statuses.length} asks, median ${window.medianMs} ms, longest ${window.longestMs} ms`
          )
        lines.push(
          `the administrator's sockets heard the bell ${heard.join(', ')} times`,
          `a plain member's heard it ${member.told()} times`,
          `the administrator's summary: ${pending.status} ${JSON.stringify(pending.body)}`
        )

        for (const status of [...quiet.statuses, ...burst.statuses])
          expect(status, 'every ask is answered').equals(200)
        for (const times of heard)
          expect(times, 'told on an administrator’s socket').within(1, 3)
        expect(member.told(), 'told on a plain member’s socket').equals(0)
        expect(pending, 'nothing is pending').deep.equals({
          status: 200,
          body: { hasPending: false }
        })
        expect(
          burst.commits - quiet.commits,
          'commits more than the quiet window'
        ).below(REQUESTS)
      } finally {
        writeFileSync(
          ctx.artifact('request-burst.log'),
          `${lines.join('\n')}\n`
        )
        for (const { ws } of bells) ws.terminate()
      }
    }
  }
})
