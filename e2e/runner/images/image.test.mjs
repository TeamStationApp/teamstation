// The stack image (stack.json, stack.sh) and its streamtest variant, as Mason snapshots.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { fakeRemoteFor, startFakeMason } from '../mason/fakeMason.mjs'
import { MasonError, masonMachines } from '../mason/machines.mjs'
import {
  BUILDER_LABEL,
  DAILY_IMAGE,
  IMAGE_JSON,
  IMAGE_SH,
  imageConfig,
  imageName,
  imageSnapshot,
  STREAMTEST_IMAGE,
  STREAMTEST_JSON,
  STREAMTEST_SH,
  variantName
} from './image.mjs'

describe('images as Mason snapshots', () => {
  const ok = async () => ({ code: 0, stdout: '', stderr: '' })
  const clientOf = fake =>
    masonMachines({
      url: fake.url,
      key: fake.key,
      fetchFn: fake.fetchFn,
      sleep: async () => {},
      pollMs: 0
    })

  it('reuses an available image and builds none', async () => {
    const fake = startFakeMason({
      snapshots: [{ id: 'ts-a', name: variantName(STREAMTEST_IMAGE) }]
    })
    assert.equal(
      await imageSnapshot(clientOf(fake), {
        name: 'x',
        remoteFor: fakeRemoteFor(ok),
        variant: STREAMTEST_IMAGE
      }),
      variantName(STREAMTEST_IMAGE)
    )
    assert.equal(fake.calls.filter(call => call.method === 'POST').length, 0)
  })

  it('waits for an image another run is building, and fails with its snapshot', async () => {
    const said = []
    const fake = startFakeMason({
      snapshots: [{ id: 'ts-b', name: imageName(), state: 'creating' }]
    })
    assert.equal(
      await imageSnapshot(clientOf(fake), {
        name: 'x',
        remoteFor: fakeRemoteFor(ok),
        say: line => said.push(line)
      }),
      imageName()
    )
    assert.ok(said.some(line => line.includes('which another run is building')))
    const failing = startFakeMason({
      snapshots: [
        { id: 'ts-c', name: imageName(), state: 'creating', ending: 'failed' }
      ]
    })
    await assert.rejects(
      imageSnapshot(clientOf(failing), {
        name: 'x',
        remoteFor: fakeRemoteFor(ok)
      }),
      /the snapshot .* is failed/
    )
  })

  it("waits for another run's snapshot when that run took the name first, and destroys its own builder", async () => {
    const fake = startFakeMason()
    const said = []
    const machines = clientOf(fake)
    const racing = {
      ...machines,
      takeSnapshot: async (id, options) => {
        // The other run's snapshot of the same image, taken a moment first.
        fake.state.snapshots.set('ts-other', {
          id: 'ts-other',
          name: options.name,
          state: 'creating'
        })
        return await machines.takeSnapshot(id, options)
      }
    }
    assert.equal(
      await imageSnapshot(racing, {
        name: 'x',
        remoteFor: fakeRemoteFor(ok),
        say: line => said.push(line),
        labels: ['lane-test']
      }),
      imageName()
    )
    assert.ok(
      said.some(line =>
        line.endsWith('is being taken by another run; waiting for it')
      )
    )
    assert.equal(fake.live().length, 0)
    assert.deepEqual(
      fake.calls.find(call => call.method === 'POST').body.labels,
      [BUILDER_LABEL, 'lane-test']
    )
    const fresh = startFakeMason()
    const other = clientOf(fresh)
    const refusing = {
      ...other,
      takeSnapshot: async () => {
        throw new Error(
          'Mason POST … answered 409: The monthly cloud budget of $200 is spent'
        )
      }
    }
    await assert.rejects(
      imageSnapshot(refusing, { name: 'x', remoteFor: fakeRemoteFor(ok) }),
      /budget/
    )
    assert.equal(fresh.live().length, 0)
    const vanished = startFakeMason()
    const gone = clientOf(vanished)
    const lost = {
      ...gone,
      takeSnapshot: async () => {
        throw new MasonError(
          'POST',
          '/x',
          409,
          'Snapshot name n is taken by ts-z'
        )
      }
    }
    await assert.rejects(
      imageSnapshot(lost, { name: 'x', remoteFor: fakeRemoteFor(ok) }),
      /was taken by another run, which no longer has it/
    )
    // A builder the caller refuses is destroyed before anything is copied or snapshotted.
    const placed = startFakeMason()
    const misplaced = clientOf(placed)
    await assert.rejects(
      imageSnapshot(misplaced, {
        name: 'x',
        remoteFor: fakeRemoteFor(ok),
        refuse: builder => new Error(`not in ${builder.region}`)
      }),
      /^Error: not in sfo3$/
    )
    assert.equal(
      placed.calls.filter(call => call.path.endsWith('/snapshots')).length,
      0
    )
    assert.equal(placed.live().length, 0)
    assert.equal(vanished.live().length, 0)
  })

  it('stops when a file cannot be copied to the builder, and destroys it', async () => {
    const fake = startFakeMason()
    const exec = async file =>
      file === 'scp'
        ? { code: 1, stdout: '', stderr: 'lost connection' }
        : { code: 0, stdout: '', stderr: '' }
    await assert.rejects(
      imageSnapshot(clientOf(fake), {
        name: 'x',
        remoteFor: fakeRemoteFor(exec)
      }),
      /copying .*stack.json failed: lost connection/
    )
    assert.equal(fake.live().length, 0)
  })
})

describe('the stack image', () => {
  it('names the image after what it is made of', () => {
    assert.equal(
      imageName(Buffer.from('a'), Buffer.from('b')),
      imageName(Buffer.from('a'), Buffer.from('b'))
    )
    assert.notEqual(
      imageName(Buffer.from('a'), Buffer.from('b')),
      imageName(Buffer.from('a'), Buffer.from('c'))
    )
    assert.match(imageName(), /^teamstation-e2e-stack-[0-9a-f]{12}$/)
    const config = imageConfig()
    assert.equal(config.postgres, '18')
    assert.deepEqual(
      [config.size, config.builderSize],
      ['s-8vcpu-16gb-amd', 's-4vcpu-8gb-amd']
    )
    // The builder's size is in the name: another builder, another image.
    const json = builderSize =>
      Buffer.from(JSON.stringify({ ...config, builderSize }))
    assert.notEqual(
      imageName(json('s-4vcpu-8gb'), Buffer.from('b')),
      imageName(json('s-8vcpu-16gb'), Buffer.from('b'))
    )
    assert.ok(config.apt.includes('build-essential'))
  })

  it('is made of stack.json and stack.sh beside it, and the variant of those and streamtest.*', () => {
    assert.deepEqual(
      [IMAGE_JSON, IMAGE_SH, STREAMTEST_JSON, STREAMTEST_SH].map(file =>
        file.split('/').slice(-2).join('/')
      ),
      [
        'images/stack.json',
        'images/stack.sh',
        'images/streamtest.json',
        'images/streamtest.sh'
      ]
    )
    assert.equal(
      variantName(DAILY_IMAGE),
      imageName(readFileSync(IMAGE_JSON), readFileSync(IMAGE_SH))
    )
    assert.equal(DAILY_IMAGE.command, 'bash /root/stack.sh /root/stack.json')
    assert.match(
      variantName(STREAMTEST_IMAGE),
      /^teamstation-streamtest-[0-9a-f]{12}$/
    )
    assert.equal(
      STREAMTEST_IMAGE.command,
      'bash /root/stack.sh /root/stack.json && bash /root/streamtest.sh /root/streamtest.json'
    )
  })
})
