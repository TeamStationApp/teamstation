import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  isCloudDeviceId,
  launchAppFresh,
  markCloudPhone,
  onCloudPhone
} from './cloudPhone'
import { ROOT } from './manifest'

/** A device that records each launch, and refuses a clear when `refuseClear`. */
function fakeDevice(refuseClear = false): {
  device: Record<string, any>
  launches: unknown[]
} {
  const launches: unknown[] = []
  return {
    launches,
    device: {
      launchApp: async (options: Record<string, unknown>) => {
        if (refuseClear && options.clearState === true)
          throw new Error('clearState is not supported on Device Farm')
        launches.push(options)
      }
    }
  }
}

describe('cloud phones', function () {
  it('knows a Device Farm phone by its hub id, on its hub or across the mesh', function () {
    expect(isCloudDeviceId('df-0a1b2c3d')).equals(true)
    expect(isCloudDeviceId('df-0a1b2c3d@hub-a')).equals(true)
    expect(isCloudDeviceId('00008110-001A2B3C@hub-a')).equals(false)
    expect(isCloudDeviceId('pixel-df-12@hub-a')).equals(false)
    expect(isCloudDeviceId('df-not-hex')).equals(false)
  })

  it('counts only a device the harness marked', function () {
    const { device } = fakeDevice()
    expect(onCloudPhone(device)).equals(false)
    markCloudPhone(device)
    expect(onCloudPhone(device)).equals(true)
    expect(onCloudPhone(undefined)).equals(false)
    expect(onCloudPhone('df-0a1b2c3d')).equals(false)
  })

  it('clears the app on a bench phone, every time', async function () {
    const { device, launches } = fakeDevice()
    await launchAppFresh(device, { appId: 'app.example', stopApp: true })
    await launchAppFresh(device, { appId: 'app.example' })
    expect(launches).deep.equals([
      { appId: 'app.example', stopApp: true, clearState: true },
      { appId: 'app.example', clearState: true }
    ])
  })

  it('launches a cloud phone’s fresh install as it is, without the clear Device Farm refuses', async function () {
    const { device, launches } = fakeDevice(true)
    markCloudPhone(device)
    await launchAppFresh(device, { appId: 'app.example', stopApp: true })
    expect(launches).deep.equals([{ appId: 'app.example', stopApp: true }])
  })

  it('asks a cloud phone for a real clear on a second fresh launch, and says why it was refused', async function () {
    const { device, launches } = fakeDevice(true)
    markCloudPhone(device)
    await launchAppFresh(device, { appId: 'app.example' })
    let failure: Error | undefined
    try {
      await launchAppFresh(device, { appId: 'app.example' })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).matches(
      /^A second fresh launch on a cloud phone must clear the app, which Device Farm refuses: clearState is not supported/
    )
    expect(launches).length(1)
  })

  it('passes a failed clear on a bench phone through as it came', async function () {
    const { device } = fakeDevice(true)
    let failure: Error | undefined
    try {
      await launchAppFresh(device, { appId: 'app.example' })
    } catch (error) {
      failure = error as Error
    }
    expect(failure?.message).equals(
      'clearState is not supported on Device Farm'
    )
  })

  it('passes options that keep the state straight through, on any phone', async function () {
    const { device, launches } = fakeDevice(true)
    markCloudPhone(device)
    await launchAppFresh(device, { appId: 'app.example', clearState: false })
    expect(launches).deep.equals([{ appId: 'app.example', clearState: false }])
  })

  it('leaves the clear out of every rig, so the devops scanner keeps none of their specs off the cloud', function () {
    const rigs = join(ROOT, 'e2e', 'rigs')
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap(name => {
        const path = join(dir, name)
        return statSync(path).isDirectory() ? files(path) : [path]
      })
    const naming = files(rigs)
      .filter(path => /\.(ts|tsx|mjs|js)$/.test(path))
      .filter(path => !/\.test\.(ts|tsx|mjs|js)$/.test(path))
      .filter(path => /\bclearState\b/.test(readFileSync(path, 'utf8')))
      .map(path => relative(ROOT, path))
    expect(naming).deep.equals([])
  })
})
