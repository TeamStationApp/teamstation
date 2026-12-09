import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { lintFile, noInfraProblems } from '../../core/lint'
import { ROOT } from '../../core/manifest'
import {
  appLink,
  openInApp,
  type ServerDevice,
  serverLink,
  setServer,
  showsOpen
} from './setServer'

const OPEN = { children: [{ type: 'Button', text: 'Open' }] }

/** A leased phone that records each call, shows `Open` when asked to, and acknowledges the link once `acknowledged` says so. */
function phone(
  options: { open?: boolean; acknowledged?: () => boolean } = {}
): { device: ServerDevice; calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = []
  const record =
    (name: string) =>
    async (arg?: unknown): Promise<unknown> => {
      calls.push([name, arg])
      return undefined
    }
  const device: ServerDevice = {
    launchApp: record('launchApp'),
    stopApp: record('stopApp'),
    openLink: record('openLink'),
    tapOn: record('tapOn'),
    assertVisible: async arg => {
      calls.push(['assertVisible', arg])
      if (options.acknowledged != null && !options.acknowledged())
        throw new Error('not visible')
    },
    hierarchy: async () => {
      calls.push(['hierarchy', undefined])
      return options.open === true ? OPEN : { children: [] }
    }
  }
  return { device, calls }
}

const noSleep = async (): Promise<void> => {}

describe('pointing a leased phone at a server', function () {
  it('names the server and the page in the develop build’s own scheme', function () {
    expect(serverLink('https://e2e-03.example.test')).equals(
      'teamstation-develop://server?origin=https%3A%2F%2Fe2e-03.example.test'
    )
    expect(serverLink(null)).equals('teamstation-develop://server?clear=1')
    expect(appLink('/groups/league/x/scheduler')).equals(
      'teamstation-develop://groups/league/x/scheduler'
    )
  })

  it('reads the system’s Open button from the hierarchy, and nothing else', function () {
    expect(showsOpen(OPEN)).equals(true)
    expect(
      showsOpen({
        children: [{ children: [{ type: 'Button', text: 'Open' }] }]
      })
    ).equals(true)
    expect(showsOpen({ children: [{ text: 'Open' }] })).equals(true)
    expect(
      showsOpen({ children: [{ type: 'StaticText', text: 'Open' }] })
    ).equals(false)
    expect(
      showsOpen({ children: [{ type: 'Button', text: 'Opened' }] })
    ).equals(false)
    expect(showsOpen(null)).equals(false)
    expect(showsOpen('Open')).equals(false)
  })

  it('opens a link through the leased iPhone, tapping Open only when it is shown', async function () {
    const shown = phone({ open: true })
    const link = appLink('games/g1')
    await openInApp({
      platform: 'ios',
      appId: 'app.example.develop',
      link,
      device: shown.device,
      sleep: noSleep
    })
    expect(shown.calls).deep.equals([
      ['stopApp', { appId: 'app.example.develop' }],
      ['openLink', { link }],
      ['hierarchy', undefined],
      ['tapOn', { text: '^Open$' }]
    ])
    const hidden = phone()
    await openInApp({
      platform: 'ios',
      appId: 'app.example.develop',
      link,
      device: hidden.device,
      sleep: noSleep
    })
    expect(hidden.calls.map(([name]) => name)).deep.equals([
      'stopApp',
      'openLink',
      'hierarchy'
    ])
    // Android opens the link with no question to answer.
    const android = phone({ open: true })
    await openInApp({
      platform: 'android',
      appId: 'app.example.develop',
      link,
      device: android.device
    })
    expect(android.calls.map(([name]) => name)).deep.equals([
      'stopApp',
      'openLink'
    ])
  })

  it('keeps the server, answering Open only when iOS shows it, then launches fresh', async function () {
    const origin = 'https://e2e-03.example.test'
    const link = serverLink(origin)
    const trusted = phone()
    await setServer({
      platform: 'ios',
      appId: 'app.example.develop',
      origin,
      device: trusted.device
    })
    expect(trusted.calls).deep.equals([
      ['stopApp', { appId: 'app.example.develop' }],
      ['openLink', { link }],
      [
        'assertVisible',
        {
          text: '.*e2e-03\\.example\\.test.*Restart TeamStation.*',
          timeout: 10000
        }
      ],
      ['launchApp', { appId: 'app.example.develop', stopApp: true }]
    ])
    let asked = 0
    const asking = phone({ open: true, acknowledged: () => asked++ > 0 })
    await setServer({
      platform: 'ios',
      appId: 'app.example.develop',
      origin: null,
      device: asking.device
    })
    expect(asking.calls.map(([name]) => name)).deep.equals([
      'stopApp',
      'openLink',
      'assertVisible',
      'hierarchy',
      'tapOn',
      'assertVisible',
      'launchApp'
    ])
    expect(asking.calls[1]).deep.equals([
      'openLink',
      { link: 'teamstation-develop://server?clear=1' }
    ])
    expect(asking.calls[5]).deep.equals([
      'assertVisible',
      { text: '.*this build.*Restart TeamStation.*' }
    ])
    let late = 0
    const notShown = phone({ acknowledged: () => late++ > 0 })
    await setServer({
      platform: 'ios',
      appId: 'app.example.develop',
      origin,
      device: notShown.device
    })
    expect(notShown.calls.map(([name]) => name)).not.includes('tapOn')
    const android = phone()
    await setServer({
      platform: 'android',
      appId: 'app.example.develop',
      origin,
      device: android.device
    })
    expect(android.calls.map(([name]) => name)).deep.equals([
      'stopApp',
      'openLink',
      'assertVisible',
      'launchApp'
    ])
  })

  it('runs no local device tool and has no command line', function () {
    const file = 'e2e/rigs/app/setServer.ts'
    const text = readFileSync(join(ROOT, file), 'utf8')
    expect(noInfraProblems(file, text)).deep.equals([])
    expect(lintFile(file, text, { frozen: false })).deep.equals([])
    expect(text).not.match(/xcrun|devicectl|simctl|require\.main/)
  })
})
