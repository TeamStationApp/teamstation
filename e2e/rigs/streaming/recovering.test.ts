import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { MaestroDevice } from '../../core/maestro'
import { driverLost, recoveringDevice, type Recovery } from './recovering'
import { masonMemorySampler, type MemoryDevice } from './samplers/masonMemory'

const RESET =
  'Get "http://localhost:9058/session/27AD/source": read tcp [::1]:60541->[::1]:9058: read: connection reset by peer (DEVICE_ERROR)'

/** A device whose calls answer from `script`, one entry per call, in order. */
function scripted(
  name: string,
  script: Array<string | Error>,
  log: string[]
): MaestroDevice {
  return new Proxy<MaestroDevice>(Object.create(null), {
    get(_target, method: string) {
      if (method === 'then') return undefined
      return async () => {
        log.push(`${name}.${method}`)
        if (method === 'detach') return undefined
        const next = script.shift() ?? 'ok'
        if (next instanceof Error) throw next
        return next
      }
    }
  })
}

describe('a recovering device', function () {
  it('tells a lost driver from an app that said no', function () {
    expect(driverLost(RESET)).equals(true)
    expect(
      driverLost(
        'Get "http://localhost:9058/session/27AD/source": context deadline exceeded (Client.Timeout exceeded while awaiting headers) (DEVICE_ERROR)'
      )
    ).equals(true)
    expect(driverLost('connect ECONNREFUSED: connection refused')).equals(true)
    expect(
      driverLost(
        'tapOnPoint: Failed to press at point for 8000ms: send request: Post "http://localhost/session/6381/appium/gestures/long_click": context deadline exceeded (Client.Timeout exceeded while awaiting headers)'
      )
    ).equals(false)
    expect(driverLost('tapOn: text="PhoneA angle": Element not found')).equals(
      false
    )
  })

  it('reattaches once when the driver is lost, retries the call, and reports it', async function () {
    const log: string[] = []
    const devices = [
      scripted('first', [new Error(RESET)], log),
      scripted('second', ['tree'], log)
    ]
    const recoveries: Recovery[] = []
    let clock = 1000
    const device = await recoveringDevice({
      role: 'iphone',
      attach: async () => devices.shift()!,
      onRecovery: recovery => recoveries.push(recovery),
      now: () => clock++
    })
    expect(await device.hierarchy()).equals('tree')
    expect(log).deep.equals([
      'first.hierarchy',
      'first.detach',
      'second.hierarchy'
    ])
    expect(recoveries).deep.equals([
      {
        atMs: 1000,
        role: 'iphone',
        call: 'hierarchy',
        error: RESET,
        recoveredMs: 1001
      }
    ])
  })

  it('passes an app error through untouched, and does not reattach twice within the cooldown', async function () {
    const log: string[] = []
    const devices = [
      scripted(
        'first',
        [new Error('Element not found'), new Error(RESET)],
        log
      ),
      scripted('second', [new Error(RESET), new Error(RESET)], log)
    ]
    const recoveries: Recovery[] = []
    const device = await recoveringDevice({
      role: 'ipad',
      attach: async () => devices.shift()!,
      onRecovery: recovery => recoveries.push(recovery),
      now: () => 5000
    })
    const failure = async (call: () => Promise<unknown>): Promise<string> =>
      await call().then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    expect(await failure(async () => await device.tapOn({ text: 'x' }))).equals(
      'Element not found'
    )
    expect(recoveries).length(0)
    // The first loss reattaches; the new driver dies at once, and stays down.
    expect(await failure(async () => await device.screenshot())).equals(RESET)
    expect(recoveries).length(1)
    expect(await failure(async () => await device.screenshot())).equals(RESET)
    expect(recoveries).length(1)
  })

  it('tries the attach again while the phone is off USB, and comes back when it returns', async function () {
    let attaches = 0
    const waits: number[] = []
    const recoveries: Recovery[] = []
    const device = await recoveringDevice({
      role: 'iphone',
      attach: async () => {
        attaches++
        if (attaches === 1) return scripted('first', [new Error(RESET)], [])
        if (attaches < 4) throw new Error('Device not found. Is it attached?')
        return scripted('back', ['tree'], [])
      },
      onRecovery: recovery => recoveries.push(recovery),
      sleep: async ms => {
        waits.push(ms)
      }
    })
    expect(await device.hierarchy()).equals('tree')
    expect(waits).deep.equals([20_000, 20_000])
    expect(recoveries[0].recoveredMs).not.equals(null)
    expect(recoveries[0].reattachError).equals(undefined)
  })

  it('reports a reattach that fails, and gives back the original error', async function () {
    let attaches = 0
    const recoveries: Recovery[] = []
    const device = await recoveringDevice({
      role: 'iphone',
      sleep: async () => undefined,
      attach: async () => {
        if (attaches++ > 0) throw new Error('no WebDriverAgent')
        return scripted('only', [new Error(RESET)], [])
      },
      onRecovery: recovery => recoveries.push(recovery)
    })
    expect(
      await device.state().then(
        () => '',
        (e: unknown) => (e as Error).message
      )
    ).equals(RESET)
    expect(recoveries[0].recoveredMs).equals(null)
    expect(recoveries[0].reattachError).equals('no WebDriverAgent')
  })

  it('retries on the new driver when another call has already reattached', async function () {
    const log: string[] = []
    let release: () => void = () => undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const first = new Proxy<MaestroDevice>(Object.create(null), {
      get(_target, method: string) {
        if (method === 'then') return undefined
        return async () => {
          log.push(`first.${method}`)
          if (method === 'detach') return undefined
          if (method === 'state') await held
          throw new Error(RESET)
        }
      }
    })
    const devices = [first, scripted('second', ['a', 'b'], log)]
    const device = await recoveringDevice({
      role: 'iphone',
      attach: async () => devices.shift()!
    })
    // `state` starts on the first driver and fails only after `hierarchy`
    // has lost it and reattached: it goes straight to the second.
    const slow = device.state()
    expect(await device.hierarchy()).equals('a')
    release()
    expect(await slow).equals('b')
    expect(log.filter(line => line === 'first.detach')).length(1)
  })

  describe('a memory sampler across a reattach', function () {
    const NOT_RUNNING = new Error('no memory sampler is running')

    /** A session that keeps samplers as maestro-d does: closing it drops them. */
    function session(
      name: string,
      log: string[],
      answers: {
        hierarchy?: Array<string | Error>
        samples?: Array<{ atMs: number; value: number }>
        stopError?: Error
        startError?: Error
      }
    ): MaestroDevice {
      let sampling = false
      const calls: Record<string, (...args: any[]) => Promise<unknown>> = {
        detach: async () => {
          sampling = false
        },
        hierarchy: async () => {
          const next = answers.hierarchy?.shift() ?? 'tree'
          if (next instanceof Error) throw next
          return next
        },
        startSampler: async () => {
          if (answers.startError != null) throw answers.startError
          sampling = true
          return { data: { started: true } }
        },
        stopSampler: async () => {
          if (answers.stopError != null) throw answers.stopError
          if (!sampling) throw NOT_RUNNING
          sampling = false
          return { data: { samples: answers.samples ?? [] } }
        }
      }
      return new Proxy<MaestroDevice>(Object.create(null), {
        get(_target, method: string) {
          if (method === 'then') return undefined
          return async (...args: unknown[]) => {
            log.push(`${name}.${method}`)
            return await calls[method](...args)
          }
        }
      })
    }

    it("hands in the old session's samples, restarts the sampler, and keeps both", async function () {
      const log: string[] = []
      const devices = [
        session('first', log, {
          hierarchy: [new Error(RESET)],
          samples: [
            { atMs: 0, value: 100 },
            { atMs: 10_000, value: 110 }
          ]
        }),
        session('second', log, {
          samples: [
            { atMs: 0, value: 120 },
            { atMs: 10_000, value: 130 }
          ]
        })
      ]
      let clock = 1000
      const recoveries: Recovery[] = []
      const device = await recoveringDevice({
        role: 'iphone',
        attach: async () => devices.shift()!,
        onRecovery: recovery => recoveries.push(recovery),
        now: () => clock
      })
      const sampler = masonMemorySampler(
        'iphone',
        device as unknown as MemoryDevice,
        'app.example.develop',
        () => clock
      )
      await sampler.start!()
      clock = 21_000
      expect(await device.hierarchy()).equals('tree')
      clock = 41_000
      const samples = (await sampler.stop!())!
      expect(samples.map(s => [s.atMs, s.bytes])).deep.equals([
        [1000, 100],
        [11_000, 110],
        [21_000, 120],
        [31_000, 130]
      ])
      expect(log).deep.equals([
        'first.startSampler',
        'first.hierarchy',
        'first.stopSampler',
        'first.detach',
        'second.startSampler',
        'second.hierarchy',
        'second.stopSampler'
      ])
      expect(recoveries[0].samplers).deep.equals({
        memory: 'kept 2 samples; restarted'
      })
    })

    it('judges the window after the reattach when the old session cannot hand its samples in', async function () {
      const devices = [
        session('first', [], {
          hierarchy: [new Error(RESET)],
          stopError: new Error(RESET)
        }),
        session('second', [], { samples: [{ atMs: 5000, value: 120 }] })
      ]
      let clock = 0
      const recoveries: Recovery[] = []
      const device = await recoveringDevice({
        role: 'ipad',
        attach: async () => devices.shift()!,
        onRecovery: recovery => recoveries.push(recovery),
        now: () => clock
      })
      const sampler = masonMemorySampler(
        'ipad',
        device as unknown as MemoryDevice,
        'app.example.develop',
        () => clock
      )
      await sampler.start!()
      clock = 60_000
      await device.hierarchy()
      clock = 90_000
      const samples = (await sampler.stop!())!
      expect(samples.map(s => [s.atMs, s.bytes])).deep.equals([[65_000, 120]])
      expect(recoveries[0].samplers?.memory).equals(
        `samples since the last start lost: ${RESET}; restarted`
      )
    })

    it('restarts the sampler when the stop itself loses the driver', async function () {
      const log: string[] = []
      const devices = [
        session('first', log, {
          stopError: new Error(RESET)
        }),
        session('second', log, { samples: [{ atMs: 0, value: 7 }] })
      ]
      let clock = 0
      const device = await recoveringDevice({
        role: 'android',
        attach: async () => devices.shift()!,
        now: () => clock
      })
      const sampler = masonMemorySampler(
        'android',
        device as unknown as MemoryDevice,
        'app.example.develop',
        () => clock
      )
      await sampler.start!()
      clock = 30_000
      expect((await sampler.stop!())!.map(s => [s.atMs, s.bytes])).deep.equals([
        [30_000, 7]
      ])
      expect(log).deep.equals([
        'first.startSampler',
        'first.stopSampler',
        'first.stopSampler',
        'first.detach',
        'second.startSampler',
        'second.stopSampler'
      ])
    })

    it('fails the stop when the sampler could not be restarted and nothing was kept', async function () {
      const devices = [
        session('first', [], {
          hierarchy: [new Error(RESET)],
          stopError: new Error(RESET)
        }),
        session('second', [], { startError: new Error('WDA not ready') })
      ]
      const recoveries: Recovery[] = []
      const device = await recoveringDevice({
        role: 'iphone',
        attach: async () => devices.shift()!,
        onRecovery: recovery => recoveries.push(recovery)
      })
      const sampler = masonMemorySampler(
        'iphone',
        device as unknown as MemoryDevice,
        'app.example.develop'
      )
      await sampler.start!()
      await device.hierarchy()
      expect(
        await sampler.stop!().then(
          () => '',
          (e: unknown) => (e as Error).message
        )
      ).equals('the memory sampler was lost in a reattach: WDA not ready')
      expect(recoveries[0].samplers?.memory).equals(
        `samples since the last start lost: ${RESET}; not restarted: WDA not ready`
      )
    })

    it('keeps the samples handed in when the device does not come back', async function () {
      let attaches = 0
      const recoveries: Recovery[] = []
      const device = await recoveringDevice({
        role: 'iphone',
        sleep: async () => undefined,
        now: () => 0,
        attach: async () => {
          if (attaches++ > 0) throw new Error('no WebDriverAgent')
          return session('only', [], {
            hierarchy: [new Error(RESET)],
            samples: [{ atMs: 0, value: 50 }]
          })
        },
        onRecovery: recovery => recoveries.push(recovery)
      })
      const sampler = masonMemorySampler(
        'iphone',
        device as unknown as MemoryDevice,
        'app.example.develop',
        () => 0
      )
      await sampler.start!()
      await device.hierarchy().catch(() => undefined)
      expect((await sampler.stop!())!.map(s => s.bytes)).deep.equals([50])
      expect(recoveries[0].samplers?.memory).equals(
        'kept 1 samples; not restarted'
      )
    })

    it('passes a sampler never carried across a reattach straight through', async function () {
      const device = await recoveringDevice({
        role: 'tv',
        attach: async () =>
          session('only', [], { samples: [{ atMs: 0, value: 1 }] })
      })
      await device.startSampler({ kind: 'memory' })
      expect(await device.stopSampler({ kind: 'memory' })).deep.equals({
        data: { samples: [{ atMs: 0, value: 1 }] }
      })
      // Never started through this device: the session's own error.
      expect(
        await device.stopSampler({ kind: 'memory' }).then(
          () => '',
          (e: unknown) => (e as Error).message
        )
      ).equals('no memory sampler is running')
    })
  })
})
