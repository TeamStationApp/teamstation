import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Deps, run } from './cli'
import * as corpus from './corpus'
import { droplet, fakeDo, fakeState } from './fakeDo'

const SECRET = '0123456789abcdef0123456789abcdef'
const NOW = new Date('2026-11-28T20:00:00Z')

function row(overrides: Partial<corpus.SourceRow>): corpus.SourceRow {
  return {
    id: 'vid_x',
    title: '2026-05-19 Example Hawks vs Example Owls 1st',
    kind: 'upload',
    status: 'ready',
    num_cameras: 1,
    start_at_source: 'filename',
    duration_sec: 6000,
    start_at: '2026-05-19T23:43:46.000Z',
    sync_offset_sec: 0,
    storage: 'spaces',
    space_secret: SECRET,
    game_id: 'gam_a',
    ...overrides
  }
}

/** A game with the three cameras and the things that are not angles. */
function game(
  id: string,
  cameras = ['1st', '3rd', 'mound']
): corpus.SourceRow[] {
  const rows = cameras.map((camera, index) =>
    row({
      id: `${id}_${camera}`,
      title: `2026-05-19 Example game ${camera}`,
      game_id: id,
      duration_sec: 6000 + index
    })
  )
  rows.push(
    row({ id: `${id}_main`, title: '2026-05-19 Example game', game_id: id }),
    row({
      id: `${id}_combined`,
      title: '2026-05-19 Example game combined',
      game_id: id,
      num_cameras: 3
    }),
    row({
      id: `${id}_live`,
      title: 'Live 2026-05-19',
      kind: 'live',
      game_id: id
    })
  )
  return rows
}

function games(three: number, two: number): corpus.SourceRow[] {
  const rows: corpus.SourceRow[] = []
  for (let i = 0; i < three; i++)
    rows.push(...game(`gam_3_${String(i).padStart(2, '0')}`))
  for (let i = 0; i < two; i++)
    rows.push(...game(`gam_2_${i}`, ['1st', 'home']))
  return rows
}

describe('the corpus', function () {
  it('keeps first, third and home (mound included), and drops the primary, live and composite', function () {
    const { games: kept, skipped } = corpus.anglesByGame(game('gam_a'))
    expect(kept.get('gam_a')?.map(one => [one.videoId, one.slot])).deep.equals([
      ['gam_a_1st', 'first'],
      ['gam_a_3rd', 'third'],
      ['gam_a_mound', 'home']
    ])
    expect(skipped).deep.equals({
      'slot main': 1,
      'slot multiAngle': 1,
      'slot live': 1
    })
  })

  it('records the prefix, start and offset each angle is lined up by', function () {
    const { games: kept } = corpus.anglesByGame([
      row({ sync_offset_sec: 1.5 }),
      row({ id: 'vid_old', title: 'Example game home', space_secret: null })
    ])
    const [first, home] = kept.get('gam_a') ?? []
    expect(first).deep.equals({
      videoId: 'vid_x',
      slot: 'first',
      startAt: '2026-05-19T23:43:46.000Z',
      syncOffsetSec: 1.5,
      durationSec: 6000,
      prefix: `videos/vid_x-${SECRET}/`
    })
    expect(home.prefix).equals('videos/vid_old/')
  })

  it('skips angles stored elsewhere or not ready, and keeps the longer of a duplicate camera', function () {
    const { games: kept, skipped } = corpus.anglesByGame([
      row({ id: 'peer', storage: 'peertube' }),
      row({ id: 'local', storage: 'local', title: 'x 3rd' }),
      row({ id: 'busy', status: 'processing', title: 'x home' }),
      row({ id: 'nostart', start_at: null, title: 'x home' }),
      row({ id: 'short', duration_sec: 100 }),
      row({ id: 'long', duration_sec: 9000 }),
      row({ id: 'shorter', duration_sec: 50 })
    ])
    expect(kept.get('gam_a')?.map(one => one.videoId)).deep.equals(['long'])
    expect(skipped).deep.equals({
      'angle on peertube': 1,
      'angle on local': 1,
      'angle not ready or without a start': 2,
      'duplicate camera': 2
    })
  })

  it('splits by game, deterministically: two of each angle count in test, three-angle validation, the rest train', function () {
    const manifest = corpus.buildManifest(games(27, 3), 7, NOW)
    const again = corpus.buildManifest(games(27, 3), 7, NOW)
    expect(again).deep.equals(manifest)
    const of = (split: corpus.Split) =>
      manifest.games.filter(one => one.split === split)
    expect(
      of('test')
        .map(one => one.angles.length)
        .sort()
    ).deep.equals([2, 2, 3, 3])
    expect(of('validation').every(one => one.angles.length === 3)).equals(true)
    expect(of('validation')).has.length(4)
    expect(of('train')).has.length(22)
    const ids = manifest.games.map(one => one.gameId)
    expect(new Set(ids).size).equals(ids.length)
    expect(
      corpus.buildManifest(games(27, 3), 8, NOW).games.map(one => one.gameId)
    ).not.deep.equals(ids)
  })

  it('fills test with three-angle games when there are too few two-angle ones, and honours the cap', function () {
    const manifest = corpus.buildManifest(games(30, 1), 1, NOW, 25)
    const test = manifest.games.filter(one => one.split === 'test')
    expect(test.map(one => one.angles.length).sort()).deep.equals([2, 3, 3, 3])
    expect(manifest.games).has.length(25)
  })

  it('refuses fewer than twenty games with two or more angles', function () {
    const rows = [...games(19, 0), ...game('gam_one', ['1st'])]
    expect(() => corpus.buildManifest(rows, 1, NOW)).throws(
      'only 19 games have two or more camera angles; training needs at least 20'
    )
  })

  it('reports counts and test games, and never a prefix', function () {
    const manifest = corpus.buildManifest(games(27, 3), 7, NOW)
    const text = corpus.report(manifest)
    expect(text).contains('corpus of 30 games (seed 7)')
    expect(text).contains('train: 22 games (1×2-angle, 21×3-angle), 65 angles')
    expect(text).contains('skipped 30: slot main')
    expect(text).not.contains(SECRET)
    expect(text).not.contains('videos/')
  })

  it('parses the query answer and refuses one that is not a JSON list', function () {
    expect(corpus.parseRows(' [] \n')).deep.equals([])
    expect(() => corpus.parseRows('ERROR: no')).throws(
      'did not answer JSON (ERROR: no)'
    )
    expect(() => corpus.parseRows('{}')).throws('did not answer a list')
  })

  it('runs psql read-only, quoted for a remote shell', function () {
    const command = corpus.manifestCommand('/srv/teamstation/serverConfig.json')
    expect(
      command.startsWith(`PGOPTIONS='-c default_transaction_read_only=on`)
    ).equals(true)
    expect(command).contains(
      'jq -r .databaseUrl /srv/teamstation/serverConfig.json'
    )
    expect(command).contains('where not v.hidden and v.game_id is not null')
    expect(() => corpus.manifestCommand('/x; rm -rf /')).throws(
      'refusing config path'
    )
  })
})

describe('the read-only Spaces key', function () {
  function keyApi() {
    const calls: Array<{ method: string; path: string; body?: unknown }> = []
    const keys = [{ name: 'autodirector-read-1' }, { name: 'deploy' }]
    return {
      calls,
      api: {
        get: async <T>(path: string) => {
          calls.push({ method: 'GET', path })
          return { keys } as T
        },
        post: async <T>(path: string, body: unknown) => {
          calls.push({ method: 'POST', path, body })
          return {
            key: {
              name: (body as { name: string }).name,
              access_key: 'AK',
              secret_key: 'SK'
            }
          } as T
        },
        put: async <T>() => ({}) as T,
        del: async (path: string) => {
          calls.push({ method: 'DELETE', path })
        }
      }
    }
  }

  it('grants read on one bucket and nothing else', async function () {
    const { api, calls } = keyApi()
    const key = await corpus.createReadKey(
      api,
      'app-teamstation-app--media',
      NOW
    )
    expect(key).deep.equals({
      name: `autodirector-read-${NOW.getTime() / 1000}`,
      accessKey: 'AK',
      secretKey: 'SK',
      bucket: 'app-teamstation-app--media'
    })
    expect(calls[0].body).deep.equals({
      name: key.name,
      grants: [{ bucket: 'app-teamstation-app--media', permission: 'read' }]
    })
  })

  it('refuses a bucket name that is not one, deletes by access key, and lists what is left', async function () {
    const { api, calls } = keyApi()
    let error: Error | undefined
    try {
      await corpus.createReadKey(api, 'Bad Bucket', NOW)
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).contains('refusing bucket name')
    await corpus.deleteKey(api, 'AK/1')
    expect(calls.at(-1)).deep.equals({
      method: 'DELETE',
      path: '/spaces/keys/AK%2F1'
    })
    expect(await corpus.readKeysLeft(api)).deep.equals(['autodirector-read-1'])
  })
})

describe('the corpus commands', function () {
  function deps(overrides: Partial<Deps> = {}) {
    const state = fakeState()
    const { api } = fakeDo(state)
    const printed: unknown[] = []
    const written = new Map<string, string>()
    const copies: string[] = []
    const ssh: string[][] = []
    const d: Deps = {
      api,
      print: line => printed.push(line),
      callerIp: async () => '198.51.100.4',
      publicKey: () => 'ssh-ed25519 AAAAmilk',
      ssh: (_target, command) => {
        ssh.push(command)
        return 0
      },
      sshRead: () => ({ status: 0, stdout: '' }),
      copyTo: (_target, local, remote) => {
        copies.push(`${local} -> ${remote}`)
        return 0
      },
      remote: () => ({ status: 0, stdout: JSON.stringify(games(27, 3)) }),
      writeSecret: (path, text) => written.set(path, text),
      readText: path => written.get(path) ?? '',
      review: async () => 'http://127.0.0.1:1/',
      sleep: async () => {},
      now: () => NOW,
      ...overrides
    }
    return { d, state, printed, written, copies, ssh }
  }

  it('writes the manifest as a secret and prints only the report', async function () {
    const t = deps()
    expect(
      await run(
        [
          'corpus',
          'manifest',
          '--host',
          'root@prod',
          '--out',
          '/s/m.json',
          '--seed',
          '7'
        ],
        t.d
      )
    ).equals(0)
    const manifest = JSON.parse(
      t.written.get('/s/m.json') ?? '{}'
    ) as corpus.Manifest
    expect(manifest.games).has.length(30)
    expect(JSON.stringify(t.printed)).not.contains(SECRET)
    expect((t.printed[0] as { report: string[] }).report[0]).equals(
      'corpus of 30 games (seed 7)'
    )
  })

  it('edits an existing manifest: drops games, adds named games in their split, keeps the rest', async function () {
    const t = deps()
    await run(['corpus', 'manifest', '--host', 'root@prod', '--out', '/s/m.json'], t.d)
    const before = JSON.parse(t.written.get('/s/m.json') ?? '{}') as corpus.Manifest
    const dropped = before.games[0].gameId
    // Production moved one angle's media since: the edit takes the new prefix and nothing else.
    const fresh = before.games[1].angles[0].prefix
    const stale = JSON.parse(JSON.stringify(before)) as corpus.Manifest
    stale.games[1].angles[0].prefix = 'videos/moved/'
    t.written.set('/s/m.json', JSON.stringify(stale))
    t.d.remote = () => ({
      status: 0,
      stdout: JSON.stringify([...games(27, 3), ...game('gam_new')])
    })
    await run(
      ['corpus', 'manifest', '--host', 'root@prod', '--out', '/s/m2.json', '--base', '/s/m.json',
        '--add', 'gam_new:test', '--drop', dropped],
      t.d
    )
    const after = JSON.parse(t.written.get('/s/m2.json') ?? '{}') as corpus.Manifest
    expect(after.games.map(one => one.gameId)).deep.equals([
      ...before.games.slice(1).map(one => one.gameId),
      'gam_new'
    ])
    expect(after.games.at(-1)).deep.include({ split: 'test' })
    expect(after.games.slice(0, -1)).deep.equals(before.games.slice(1))
    expect(after.seed).equals(before.seed)
    expect(after.games[0].angles[0].prefix).equals(fresh)
    const orphan = corpus.editManifest(
      { ...before, games: [{ gameId: 'gam_old', split: 'train', angles: [{ ...before.games[1].angles[0], videoId: 'vid_gone', prefix: 'videos/kept/' }] }] },
      [],
      [],
      [],
      NOW
    )
    expect(orphan.games[0].angles[0].prefix).equals('videos/kept/')
    const errors: string[] = []
    for (const add of ['gam_new:somewhere', `${before.games[1].gameId}:train`, 'gam_none:train']) {
      try {
        await run(['corpus', 'manifest', '--host', 'root@prod', '--out', '/s/m3.json', '--base', '/s/m.json', '--add', add], t.d)
      } catch (caught) {
        errors.push((caught as Error).message)
      }
    }
    expect(errors).deep.equals([
      '--add wants <game>:<split>, not gam_new:somewhere',
      `${before.games[1].gameId} is already in the corpus`,
      'gam_none has 0 usable angle(s); it needs two or more'
    ])
  })

  it('stops when the query fails, and needs a host and an output', async function () {
    const t = deps({ remote: () => ({ status: 3, stdout: '' }) })
    const errors: string[] = []
    for (const args of [
      ['corpus', 'manifest', '--host', 'root@prod', '--out', '/s/m.json'],
      ['corpus', 'manifest', '--out', '/s/m.json'],
      ['corpus', 'manifest', '--host', 'root@prod']
    ]) {
      try {
        await run(args, t.d)
      } catch (caught) {
        errors.push((caught as Error).message)
      }
    }
    expect(errors).deep.equals([
      'the manifest query on root@prod exited 3',
      '--host is required',
      '--out is required'
    ])
  })

  it('creates, deletes and lists read keys, writing the key as a secret', async function () {
    const t = deps()
    const posted: unknown[] = []
    t.d.api = {
      ...t.d.api,
      post: async <T>(_path: string, body: unknown) => {
        posted.push(body)
        return {
          key: {
            name: 'autodirector-read-9',
            access_key: 'AK',
            secret_key: 'SK'
          }
        } as T
      },
      del: async () => {},
      get: async <T>() => ({ keys: [] }) as T
    }
    await run(
      [
        'corpus',
        'key',
        'create',
        '--bucket',
        'app-teamstation-app--media',
        '--out',
        '/s/k.json'
      ],
      t.d
    )
    expect(JSON.parse(t.written.get('/s/k.json') ?? '{}').secretKey).equals(
      'SK'
    )
    await run(['corpus', 'key', 'delete', '--key-file', '/s/k.json'], t.d)
    await run(['corpus', 'keys'], t.d)
    expect(t.printed).deep.equals([
      {
        created: 'autodirector-read-9',
        bucket: 'app-teamstation-app--media',
        permission: 'read'
      },
      { deleted: 'autodirector-read-9' },
      { readKeysLeft: [] }
    ])
    expect(JSON.stringify(t.printed)).not.contains('SK')
  })

  it('pushes the manifest and key to a Droplet and restricts both', async function () {
    const t = deps()
    t.state.droplets.push(droplet())
    await run(
      [
        'corpus',
        'push',
        'autodirector-4000adax1-1',
        '--manifest',
        '/s/m.json',
        '--key-file',
        '/s/k.json'
      ],
      t.d
    )
    expect(t.copies).deep.equals([
      '/s/m.json -> /mnt/autodirector-corpus/manifest.json',
      '/s/k.json -> /root/.spaces-read'
    ])
    expect(t.ssh).deep.equals([
      [
        'chmod',
        '600',
        '/mnt/autodirector-corpus/manifest.json',
        '/root/.spaces-read'
      ]
    ])
  })

  it('refuses a push without a name or address, or when a copy or chmod fails', async function () {
    const errors: string[] = []
    const attempt = async (t: ReturnType<typeof deps>, args: string[]) => {
      try {
        await run(args, t.d)
      } catch (caught) {
        errors.push((caught as Error).message)
      }
    }
    const push = [
      'corpus',
      'push',
      'autodirector-4000adax1-1',
      '--manifest',
      'm',
      '--key-file',
      'k'
    ]
    const noName = deps()
    await attempt(noName, ['corpus', 'push', '--manifest', 'm'])
    const noIp = deps()
    noIp.state.droplets.push(droplet({ networks: undefined }))
    await attempt(noIp, push)
    const badCopy = deps({ copyTo: () => 1 })
    badCopy.state.droplets.push(droplet())
    await attempt(badCopy, push)
    const badChmod = deps({ ssh: () => 1 })
    badChmod.state.droplets.push(droplet())
    await attempt(badChmod, push)
    expect(errors).deep.equals([
      'corpus push needs a Droplet name',
      'autodirector-4000adax1-1 has no public address yet',
      'copying to autodirector-4000adax1-1:/mnt/autodirector-corpus/manifest.json failed',
      'could not restrict the copies on autodirector-4000adax1-1'
    ])
  })

  it('prints usage for an unknown corpus command', async function () {
    const t = deps()
    expect(await run(['corpus', 'nope'], t.d)).equals(2)
    expect(await run(['corpus', 'key', 'nope'], t.d)).equals(2)
  })
})
