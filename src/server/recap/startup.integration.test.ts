import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import { it } from 'mocha'

import { asGameRecap, type GameRecap } from '../../common/gameRecap'
import { accountHarness } from '../../test/accountHarness'
import { fakeAnthropic, fakeRecap } from '../../test/fakeAnthropic'
import { fixtureUserId } from '../../test/insertFixtureUsers'
import { walkOffGame } from '../../test/recapGames'
import { recapWorld } from '../../test/recapWorld'
import { databaseUrlOf } from '../../test/screenScopeNotices'

const GAME = 'gam_recap_startup'

/** A free port on the loopback interface. */
async function freePort(): Promise<number> {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  if (address == null || typeof address === 'string')
    throw new Error('No test port')
  await new Promise<void>(resolve =>
    probe.close(() => {
      resolve()
    })
  )
  return address.port
}

async function until<T>(
  what: string,
  read: () => Promise<T | undefined> | T | undefined
): Promise<T> {
  const deadline = Date.now() + 45_000
  for (;;) {
    const found = await read()
    if (found !== undefined) return found
    if (Date.now() > deadline) throw new Error(`Never came: ${what}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

/** The server as `npm start` runs it, in one process of its own. */
it('serves a game’s recap, and writes it, from the production server’s own start', async function () {
  this.timeout(180000)
  const h = await accountHarness()
  const world = await recapWorld(h.db)
  const model = await fakeAnthropic()
  const tess = await fakeAnthropic()
  const folder = await mkdtemp(join(tmpdir(), 'recap-startup-'))
  try {
    await h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', fixtureUserId(101))
      .execute()
    await world.addGame(GAME)
    // Nothing is queued: the visit through the server's own route asks for it.
    await world.post(GAME, await walkOffGame(), { recap: 'forget' })
    const port = await freePort()
    await writeFile(
      join(folder, 'serverConfig.json'),
      JSON.stringify({
        databaseUrl: await databaseUrlOf(h.db),
        listenHost: '127.0.0.1',
        listenPort: port,
        clusterWorkers: 1,
        statsBuilder: false,
        live: { enabled: false },
        workDir: folder,
        mediaDir: folder,
        sessionSecret: 'synthetic-session-fixture',
        mediaSecret: 'synthetic-media-fixture',
        logRequests: false,
        recap: { apiKey: 'test-key-placeholder', baseUrl: model.baseUrl },
        tess: { apiKey: 'test-key-placeholder', baseUrl: tess.baseUrl }
      })
    )
    const child = spawn(
      process.execPath,
      [
        '-r',
        resolve('node_modules/sucrase/register'),
        resolve('src/server/index.ts')
      ],
      {
        cwd: folder,
        env: { ...process.env, NODE_ENV: 'test' },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    const exited = once(child, 'exit')
    let logs = ''
    const hear = (chunk: Buffer): void => {
      logs += chunk.toString('utf8')
    }
    child.stdout.on('data', hear)
    child.stderr.on('data', hear)
    const request = async (
      method: string,
      path: string,
      body?: unknown
    ): Promise<any> => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${h.tokens.get(101)!}`,
          'content-type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      const answer = await response.json()
      expect(response.status, JSON.stringify(answer)).equals(200)
      return answer
    }
    const recap = async (): Promise<GameRecap> =>
      asGameRecap(await request('GET', `/games/${GAME}/recap`))
    try {
      await until('the server listening', () => {
        if (child.exitCode != null)
          throw new Error(`The server exited ${child.exitCode}: ${logs}`)
        return logs.includes(' listening on ') ? true : undefined
      })
      // Each feature's own provider is asked about its slug.
      const changed = await request('PUT', '/node/model-settings', {
        tessSlug: 'claude-demo-1',
        recapSlug: 'claude-demo-2'
      })
      expect(changed.unchecked).deep.equals([])
      expect(tess.calls).deep.equals([
        { path: '/v1/models/claude-demo-1', model: 'claude-demo-1' }
      ])
      expect(model.calls.splice(0)).deep.equals([
        { path: '/v1/models/claude-demo-2', model: 'claude-demo-2' }
      ])
      expect((await recap()).status).equals('pending')
      const written = await until('the recap', async () => {
        const answer = await recap()
        return answer.status === 'pending' ? undefined : answer
      })
      expect(written.status, logs).equals('ready')
      expect(model.calls.map(call => call.path)).deep.equals(['/v1/messages'])
      expect(model.calls[0].model).equals('claude-demo-2')
      expect(written.document).deep.equals(fakeRecap(model.calls[0].recap!))
    } finally {
      child.kill('SIGTERM')
      await exited
    }
    // It stopped by itself, the recap worker with it.
    expect(child.exitCode, logs).equals(0)
  } finally {
    await model.close()
    await tess.close()
    await world.close()
    await h.close()
    await rm(folder, { recursive: true, force: true })
  }
})
