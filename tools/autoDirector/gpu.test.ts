import { expect } from 'chai'
import { describe, it } from 'mocha'

import { cloudInit, copySourceInit, safeBranch } from './cloudInit'
import { doApi, tokenFromEnv } from './doApi'
import { droplet, fakeDo, fakeState } from './fakeDo'
import * as gpu from './gpu'

const NOW = new Date('2026-11-28T20:00:00Z')
const NOW_SEC = NOW.getTime() / 1000

function upOptions(overrides: Partial<gpu.UpOptions> = {}): gpu.UpOptions {
  return {
    sizeSlug: 'gpu-4000adax1-20gb',
    hours: 3,
    callerIp: '198.51.100.4',
    publicKey: 'ssh-ed25519 AAAAmilk paul@milk\n',
    keyName: 'milk (autodirector)',
    userData: '#!/bin/bash\n',
    now: NOW,
    ...overrides
  }
}

async function rejects(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a rejection')
}

describe('gpu up', function () {
  it('creates the Droplet with its size, image, volume, key, tags and boot script', async function () {
    const state = fakeState()
    const { api } = fakeDo(state)
    const created = await gpu.up(api, upOptions())

    expect(created.region).equals('tor1')
    expect(created.copyFrom).equals(undefined)
    expect(created.droplet.name).equals(`autodirector-4000adax1-${NOW_SEC}`)
    const [made] = state.droplets
    expect(made.size_slug).equals('gpu-4000adax1-20gb')
    expect(made.tags).deep.equals([
      'autodirector',
      `autodirector-expires-${NOW_SEC + 3 * 3600}`
    ])
    expect(state.volumes.map(one => one.name)).deep.equals([
      'autodirector-corpus'
    ])
    expect(state.firewalls[0].inbound_rules).deep.equals([
      {
        protocol: 'tcp',
        ports: '22',
        sources: { addresses: ['198.51.100.4/32'] }
      }
    ])
    // The Mac's key was already on the account, so none is added.
    expect(state.keys).has.length(1)
  })

  it('sends the resolved image, the volume id and the key id', async function () {
    const state = fakeState()
    const { api, calls } = fakeDo(state)
    await gpu.up(api, upOptions())
    const body = calls.find(
      one => one.method === 'POST' && one.path === '/droplets'
    )?.body as Record<string, unknown>
    expect(body.image).equals('gpu-h100x1-base')
    expect(body.region).equals('tor1')
    expect(body.ssh_keys).deep.equals([7])
    expect(body.volumes).deep.equals([state.volumes[0].id])
    expect(body.user_data).equals('#!/bin/bash\n')
  })

  it('reuses the volume and moves the firewall to the new caller address', async function () {
    const state = fakeState()
    const { api, calls } = fakeDo(state)
    await gpu.up(api, upOptions())
    state.droplets = []
    await gpu.up(api, upOptions({ callerIp: '198.51.100.77' }))

    expect(state.volumes).has.length(1)
    expect(state.firewalls).has.length(1)
    expect(calls.some(one => one.method === 'PUT')).equals(true)
    expect(JSON.stringify(state.firewalls[0].inbound_rules)).contains(
      '198.51.100.77/32'
    )
  })

  it('adds a public key the account does not have, by its type and body only', async function () {
    const state = fakeState()
    const { api } = fakeDo(state)
    await gpu.up(
      api,
      upOptions({ publicKey: 'ssh-ed25519 AAAAnew someone@else' })
    )
    expect(state.keys.map(one => one.public_key)).deep.equals([
      'ssh-ed25519 AAAAmilk paul@milk',
      'ssh-ed25519 AAAAnew'
    ])
  })

  it('refuses a second Droplet of the same size while one runs', async function () {
    const state = fakeState()
    state.droplets.push(droplet({ name: 'autodirector-4000adax1-already' }))
    const { api } = fakeDo(state)
    const error = await rejects(gpu.up(api, upOptions()))
    expect(error.message).contains(
      'autodirector-4000adax1-already is already running'
    )
    expect(state.droplets).has.length(1)
  })

  it('refuses hours outside 0–24 before calling anything', async function () {
    const state = fakeState()
    const { api, calls } = fakeDo(state)
    for (const hours of [0, -1, 25, Number.NaN]) {
      const error = await rejects(gpu.up(api, upOptions({ hours })))
      expect(error.message).contains('--hours')
    }
    expect(calls).has.length(0)
  })

  it('names the sizes on offer when asked for one the account lacks', async function () {
    const { api } = fakeDo(fakeState())
    const error = await rejects(
      gpu.up(api, upOptions({ sizeSlug: 'gpu-6000adax1-48gb' }))
    )
    expect(error.message).equals(
      'gpu-6000adax1-48gb is not a GPU size this account has (gpu-4000adax1-20gb)'
    )
  })

  it('refuses a GPU size that is sold out everywhere', async function () {
    for (const sold of [{ available: false }, { regions: [] }]) {
      const state = fakeState()
      state.sizes[0] = { ...state.sizes[0], ...sold }
      const { api } = fakeDo(state)
      const error = await rejects(gpu.up(api, upOptions()))
      expect(error.message).equals(
        'gpu-4000adax1-20gb is sold out in every region right now'
      )
    }
  })

  it('refuses when the NVIDIA image is not offered where the size is', async function () {
    const state = fakeState()
    state.images = [{ slug: 'gpu-h100x1-base', regions: ['sfo3'] }]
    const { api } = fakeDo(state)
    const error = await rejects(gpu.up(api, upOptions()))
    expect(error.message).equals(
      'the image gpu-h100x1-base is not offered where gpu-4000adax1-20gb is (tor1)'
    )
    state.images = []
    expect((await rejects(gpu.up(api, upOptions()))).message).contains(
      'is not offered where'
    )
  })

  it('goes where the size is offered, with a blank volume there and the copy to make', async function () {
    const state = fakeState()
    state.sizes[0] = { ...state.sizes[0], regions: ['nyc2', 'sfo3'] }
    state.images = [{ slug: 'gpu-h100x1-base', regions: ['tor1', 'sfo3'] }]
    state.volumes.push(corpusVolume('vol-tor', 'tor1'))
    const { api } = fakeDo(state)
    const made = await gpu.up(api, upOptions())
    expect(made.region).equals('sfo3')
    expect(made.droplet.region).deep.equals({ slug: 'sfo3' })
    expect(made.copyFrom?.id).equals('vol-tor')
    expect(made.volume.region.slug).equals('sfo3')
    expect(state.volumes.map(one => one.region.slug)).deep.equals([
      'tor1',
      'sfo3'
    ])
  })

  it('prefers the region of the newest copy, then tor1', async function () {
    const state = fakeState()
    state.sizes[0] = { ...state.sizes[0], regions: ['tor1', 'sfo3', 'nyc2'] }
    state.images = [
      { slug: 'gpu-h100x1-base', regions: ['tor1', 'sfo3', 'nyc2'] }
    ]
    state.volumes.push(corpusVolume('vol-tor', 'tor1'), {
      ...corpusVolume('vol-sfo', 'sfo3'),
      tags: ['autodirector', 'autodirector-corpus-current']
    })
    const { api } = fakeDo(state)
    const made = await gpu.up(api, upOptions())
    expect(made.region).equals('sfo3')
    expect(made.copyFrom).equals(undefined)
  })
})

function corpusVolume(id: string, region: string): gpu.Volume {
  return {
    id,
    name: 'autodirector-corpus',
    region: { slug: region },
    droplet_ids: [],
    tags: ['autodirector']
  }
}

describe('the corpus volumes', function () {
  it('takes the tagged volume as newest, else tor1, else any', function () {
    const tor = corpusVolume('t', 'tor1')
    const sfo = corpusVolume('s', 'sfo3')
    const nyc = corpusVolume('n', 'nyc2')
    expect(gpu.currentVolume([])).equals(undefined)
    expect(gpu.currentVolume([sfo, tor])).equals(tor)
    expect(gpu.currentVolume([nyc, sfo])).equals(nyc)
    const tagged = { ...sfo, tags: ['autodirector-corpus-current'] }
    expect(gpu.currentVolume([tor, tagged])).equals(tagged)
  })

  it('lists only volumes with the corpus name', async function () {
    const state = fakeState()
    state.volumes.push(corpusVolume('a', 'tor1'), {
      ...corpusVolume('b', 'tor1'),
      name: 'other'
    })
    const { api } = fakeDo(state)
    expect((await gpu.corpusVolumes(api)).map(one => one.id)).deep.equals(['a'])
  })

  it('moves the newest-copy tag, creating the tag once', async function () {
    const state = fakeState()
    const tor = corpusVolume('t', 'tor1')
    const sfo = corpusVolume('s', 'sfo3')
    state.volumes.push(tor, sfo)
    const { api, calls } = fakeDo(state)
    await gpu.markCurrent(api, sfo, tor)
    expect(sfo.tags).deep.equals([
      'autodirector',
      'autodirector-corpus-current'
    ])
    expect(tor.tags).deep.equals(['autodirector'])
    await gpu.markCurrent(api, tor, sfo)
    expect(tor.tags).deep.equals([
      'autodirector',
      'autodirector-corpus-current'
    ])
    expect(sfo.tags).deep.equals(['autodirector'])
    expect(calls.filter(one => one.path === '/tags')).has.length(1)
  })

  it('starts a read-only copy source in the volume region, and refuses an attached volume', async function () {
    const state = fakeState()
    const tor = corpusVolume('t', 'tor1')
    state.volumes.push(tor)
    const { api } = fakeDo(state)
    const options = {
      publicKey: 'ssh-ed25519 AAAAmilk',
      keyName: 'milk',
      userData: 'mount ro',
      now: NOW
    }
    const source = await gpu.startCopySource(api, tor, options)
    expect(source.name).equals(`autodirector-copy-${NOW_SEC}`)
    expect(source.region).deep.equals({ slug: 'tor1' })
    expect(source.size_slug).equals('s-2vcpu-4gb')
    expect(source.tags).deep.equals([
      'autodirector',
      `autodirector-expires-${NOW_SEC + 3 * 3600}`
    ])
    tor.droplet_ids = [42]
    const error = await rejects(gpu.startCopySource(api, tor, options))
    expect(error.message).contains(
      'the tor1 corpus volume is attached to Droplet 42'
    )
    expect(
      (
        await gpu.startCopySource(api, corpusVolume('gone', 'ams3'), {
          ...options,
          now: undefined
        })
      ).region
    ).deep.equals({ slug: 'ams3' })
  })
})

describe('gpu reap', function () {
  it('destroys only tagged Droplets whose expiry has passed', async function () {
    const state = fakeState()
    state.droplets.push(
      droplet({
        id: 1,
        name: 'expired',
        tags: ['autodirector', `autodirector-expires-${NOW_SEC - 1}`]
      }),
      droplet({
        id: 2,
        name: 'current',
        tags: ['autodirector', `autodirector-expires-${NOW_SEC + 60}`]
      }),
      droplet({ id: 3, name: 'no-expiry', tags: ['autodirector'] }),
      droplet({
        id: 4,
        name: 'bad-expiry',
        tags: ['autodirector', 'autodirector-expires-soon']
      }),
      droplet({
        id: 5,
        name: 'cloudy1',
        tags: ['cloudy', `autodirector-expires-${NOW_SEC - 1}`]
      })
    )
    const { api, calls } = fakeDo(state)
    expect(await gpu.reap(api, NOW)).deep.equals(['expired'])
    expect(state.droplets.map(one => one.name)).deep.equals([
      'current',
      'no-expiry',
      'bad-expiry',
      'cloudy1'
    ])
    expect(calls.some(one => one.path.startsWith('/volumes'))).equals(false)
  })
})

describe('gpu status and down', function () {
  it('sums hours and the cost billed so far, by the started hour', async function () {
    const state = fakeState()
    state.droplets.push(
      droplet({
        created_at: '2026-11-28T17:30:00Z',
        tags: ['autodirector', `autodirector-expires-${NOW_SEC + 3600}`]
      })
    )
    const { api } = fakeDo(state)
    expect(await gpu.status(api, NOW)).deep.equals([
      {
        name: 'autodirector-4000adax1-1',
        size: 'gpu-4000adax1-20gb',
        region: 'tor1',
        status: 'active',
        ip: '203.0.113.9',
        hoursUp: 2.5,
        costSoFar: 2.28,
        expiresAt: '2026-11-28T21:00:00.000Z'
      }
    ])
  })

  it('bills a just-started Droplet one hour and shows a missing expiry and address', async function () {
    const state = fakeState()
    state.droplets.push(
      droplet({
        created_at: '2026-11-28T19:59:00Z',
        networks: undefined,
        region: undefined,
        size_slug: 'gone'
      })
    )
    const { api } = fakeDo(state)
    const [row] = await gpu.status(api, NOW)
    expect(row.costSoFar).equals(0)
    expect(row.ip).equals('')
    expect(row.expiresAt).equals('none')
    expect(row.region).equals('')
  })

  it('is empty, without asking for sizes, when nothing runs', async function () {
    const { api, calls } = fakeDo(fakeState())
    expect(await gpu.status(api, NOW)).deep.equals([])
    expect(calls.map(one => one.path)).deep.equals([
      '/droplets?tag_name=autodirector&per_page=200'
    ])
  })

  it('destroys a Droplet by name and leaves the volume', async function () {
    const state = fakeState()
    state.volumes.push({
      id: 'vol-1',
      name: 'autodirector-corpus',
      region: { slug: 'tor1' }
    })
    state.droplets.push(droplet())
    const { api } = fakeDo(state)
    await gpu.down(api, 'autodirector-4000adax1-1')
    expect(state.droplets).has.length(0)
    expect(state.volumes).has.length(1)
  })

  it('refuses to destroy a name it does not know', async function () {
    const { api } = fakeDo(fakeState())
    const error = await rejects(gpu.down(api, 'cloudy1'))
    expect(error.message).equals('no autodirector Droplet is named cloudy1')
  })
})

describe('the DigitalOcean client', function () {
  const SENTINEL = 'dop_v1_SENTINEL_TOKEN_0123456789'

  it('reads the token from the environment only, and refuses an empty one', function () {
    expect(tokenFromEnv({ DIGITALOCEAN_TOKEN: ` ${SENTINEL}\n` })).equals(
      SENTINEL
    )
    expect(() => tokenFromEnv({})).throws('DIGITALOCEAN_TOKEN is not set')
  })

  it('sends the token as a bearer header and never puts it in an error', async function () {
    const seen: string[] = []
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).authorization))
      if (url.endsWith('/droplets/9'))
        return new Response(null, { status: 204 })
      if (url.endsWith('/broken'))
        return new Response('not json', { status: 500 })
      return new Response(
        JSON.stringify({ id: 'unauthorized', message: `bad ${'x'}` }),
        {
          status: 401
        }
      )
    }) as typeof fetch
    const api = doApi(SENTINEL, fetcher)

    await api.del('/droplets/9')
    const error = await rejects(api.get('/sizes'))
    expect(error.message).equals('GET /sizes answered 401: bad x')
    const broken = await rejects(api.post('/broken', { a: 1 }))
    expect(broken.message).equals('POST /broken answered 500: not json')
    expect(seen).deep.equals([
      `Bearer ${SENTINEL}`,
      `Bearer ${SENTINEL}`,
      `Bearer ${SENTINEL}`
    ])
    expect(error.message + broken.message).not.contains(SENTINEL)
  })

  it('parses a JSON answer for get, post and put', async function () {
    const fetcher = (async (_url: string, init: RequestInit) =>
      new Response(
        JSON.stringify({ method: init.method, body: init.body ?? null })
      )) as typeof fetch
    const api = doApi('t', fetcher)
    expect(await api.get('/a')).deep.equals({ method: 'GET', body: null })
    expect(await api.post('/a', { x: 1 })).deep.equals({
      method: 'POST',
      body: '{"x":1}'
    })
    expect(await api.put('/a', { y: 2 })).deep.equals({
      method: 'PUT',
      body: '{"y":2}'
    })
  })
})

describe('the first-boot script', function () {
  it('mounts a copy source read-only and never formats it', function () {
    const script = copySourceInit()
    expect(script).contains(
      'mount -o ro,noload /dev/disk/by-id/scsi-0DO_Volume_autodirector-corpus /mnt/autodirector-corpus'
    )
    expect(script).not.contains('mkfs')
    expect(script).not.contains('fstab')
    expect(script.trimEnd().endsWith('> /var/lib/autodirector-ready')).equals(
      true
    )
  })

  it('mounts the volume, formats it only when blank, and checks out the branch', function () {
    const script = cloudInit('paul/autoDirectorTraining')
    expect(script.startsWith('#!/bin/bash\nset -euxo pipefail\n')).equals(true)
    expect(script).contains(
      'blkid /dev/disk/by-id/scsi-0DO_Volume_autodirector-corpus || mkfs.ext4'
    )
    expect(script).contains(
      '--branch paul/autoDirectorTraining https://github.com/TeamStationApp/teamstation.git'
    )
    expect(script).contains('sparse-checkout set tools/autoDirector')
    expect(script).contains('uv sync --extra gpu')
    expect(script.trimEnd().endsWith('> /var/lib/autodirector-ready')).equals(
      true
    )
  })

  it('refuses a branch name a shell could misread', function () {
    expect(safeBranch('paul/a.b-c_d')).equals('paul/a.b-c_d')
    expect(() => cloudInit('paul/x; rm -rf /')).throws('refusing branch name')
  })
})
