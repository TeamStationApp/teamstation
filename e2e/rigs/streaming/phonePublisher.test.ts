import { expect } from 'chai'

import { BlockedError } from '../../core/result'
import {
  clear,
  shapeLink,
  SHAPING_GAP,
  whileShaped
} from '../platform/phoneNetwork'
import {
  flatten,
  PhonePublisher,
  SLOW_UPLOAD,
  UPLOAD_CUT
} from './phonePublisher'
import { fakeDevice } from './surfaces/fakes.test'

/** The real shaping helpers, as a spec that shapes the phone hands them in. */
const SHAPING = { shapeLink, whileShaped, clear }

const noSleep = async (): Promise<void> => undefined

const SLIDER = {
  children: [
    {
      id: 'slide-to-stop-knob',
      bounds: { x: 10, y: 100, width: 40, height: 40 }
    },
    {
      id: 'slide-to-stop-track',
      bounds: { x: 0, y: 100, width: 300, height: 40 }
    }
  ]
}

/** A phone whose screen shows `visible` texts and ids, and nothing else. */
function phone(visible: string[]): ReturnType<typeof fakeDevice> {
  return fakeDevice({
    assertVisible: (arg: unknown) => {
      const target = arg as { text?: string; id?: string }
      if (!visible.includes(target.text ?? target.id ?? '')) {
        throw new Error('not shown')
      }
    },
    scrollUntilVisible: (arg: unknown) => {
      const { element } = arg as { element: { text?: string; id?: string } }
      // The game page's Record Video is always there to scroll to.
      if (element.text === 'Record Video') return
      if (!visible.includes(element.text ?? element.id ?? '')) {
        throw new Error('not found')
      }
    },
    hierarchy: visible.includes('Name this camera angle')
      ? { type: 'EditText', text: 'PhoneA' }
      : SLIDER
  })
}

function publisher(
  device: ReturnType<typeof fakeDevice>['device']
): PhonePublisher {
  return new PhonePublisher({
    device: device as never,
    appId: 'app.teamstation.develop',
    gameLink: 'teamstation://games/g1?tab=watch',
    angle: 'PhoneA',
    sleep: noSleep,
    shaping: SHAPING
  })
}

describe('a publishing phone', function () {
  it('names a new camera for its angle and starts the stream', async function () {
    const { device, calls } = phone([
      'Name this camera angle',
      '^PhoneA$',
      'broadcast-button'
    ])
    await publisher(device).start()
    const acts = calls.filter(
      call => !['assertVisible', 'hierarchy'].includes(call[0])
    )
    expect(acts).deep.equals([
      ['launchApp', { appId: 'app.teamstation.develop', stopApp: true }],
      ['openLink', { link: 'teamstation://games/g1?tab=watch' }],
      [
        'scrollUntilVisible',
        {
          element: { text: 'Record Video' },
          direction: 'DOWN',
          timeout: 30_000,
          centerElement: true
        }
      ],
      ['tapOn', { text: 'Record Video' }],
      ['inputText', { text: 'PhoneA' }],
      ['tapOn', { text: 'Record with this phone' }],
      ['tapOn', { id: 'broadcast-button' }]
    ])
  })

  it('retypes a truncated name and checks the value on the iOS input', async function () {
    let value = ''
    let retried = false
    const { device, calls } = fakeDevice({
      hierarchy: {
        type: 'TextField',
        id: 'Camera angle',
        text: 'Camera angle'
      },
      inputText: ({ text }: { text: string }) => {
        if (retried || text !== 'h') value += text
      },
      eraseText: () => {
        value = ''
        retried = true
      },
      assertVisible: ({ text, id }: { text?: string; id?: string }) => {
        if (
          ['Camera angle', 'camera-name'].includes(id ?? '') &&
          text === `^${value}$`
        )
          return
        if (text === 'Name this camera angle' || id === 'broadcast-button')
          return
        throw new Error('not shown')
      }
    })
    await publisher(device).start()
    expect(value).equals('PhoneA')
    expect(calls.filter(([name]) => name === 'eraseText')).length(1)
  })

  it('stops before recording when the field still has the wrong name', async function () {
    const { device, calls } = fakeDevice({
      hierarchy: { type: 'EditText', text: 'PneA' }
    })
    const failure = await publisher(device)
      .start()
      .catch((error: unknown) => (error as Error).message)
    expect(failure).equals(
      'PhoneA: the camera name field did not show the requested angle'
    )
    expect(calls.filter(([name]) => name === 'tapOn')).deep.equals([
      ['tapOn', { text: 'Record Video' }]
    ])
  })

  it('reopens a camera that already has its name', async function () {
    const { device, calls } = phone(['broadcast-button', '^PhoneA$'])
    await publisher(device).start()
    expect(calls.some(call => call[0] === 'inputText')).equals(false)
  })

  it('does not broadcast an already named camera under the wrong label', async function () {
    const { device, calls } = phone(['broadcast-button', '^PneA$'])
    const failure = await publisher(device)
      .start()
      .catch((error: unknown) => (error as Error).message)
    expect(failure).equals(
      'PhoneA: the camera preview showed a different angle'
    )
    expect(calls).not.deep.include(['tapOn', { id: 'broadcast-button' }])
  })

  it('says when the camera never opens, or the stream never starts', async function () {
    const closed = phone([])
    expect(
      await publisher(closed.device)
        .start()
        .catch((e: unknown) => (e as Error).message)
    ).equals('PhoneA: the camera screen did not open')
    const idle = phone([
      'broadcast-button',
      '^PhoneA$',
      'Press record to start stream'
    ])
    expect(
      await publisher(idle.device)
        .start()
        .catch((e: unknown) => (e as Error).message)
    ).equals('PhoneA: the broadcast button did not start the stream')
  })

  it('stops by sliding the knob to the end of its track, then closes', async function () {
    const { device, calls } = phone(['Press record to start stream'])
    await publisher(device).stop()
    expect(calls.find(call => call[0] === 'swipe')![1]).deep.equals({
      startX: 30,
      startY: 120,
      endX: 296,
      endY: 120,
      duration: 800
    })
    expect(calls.at(-1)).deep.equals(['tapOn', { id: 'camera-close' }])
    const stuck = phone([])
    expect(
      await publisher(stuck.device)
        .stop()
        .catch((e: unknown) => (e as Error).message)
    ).equals('PhoneA: Slide to Stop did not stop the stream')
  })

  it('walks a hierarchy depth first', function () {
    expect(flatten(SLIDER).map(node => node.id)).deep.equals([
      undefined,
      'slide-to-stop-knob',
      'slide-to-stop-track'
    ])
    expect(flatten(undefined)).deep.equals([])
  })

  describe('dropping out', function () {
    /** A publisher whose sleeps are recorded among the phone's calls. */
    function timed(
      device: ReturnType<typeof fakeDevice>['device'],
      calls: Array<[string, unknown]>,
      extra: { cameraRowId?: () => Promise<string> } = {}
    ): PhonePublisher {
      return new PhonePublisher({
        device: device as never,
        appId: 'app.teamstation.develop',
        gameLink: 'teamstation://games/g1?tab=watch',
        angle: 'PhoneA',
        sleep: async ms => {
          calls.push(['sleep', ms])
        },
        shaping: SHAPING,
        ...extra
      })
    }

    it('kills the app, relaunches it, opens the game, its Cameras row and the phone’s camera row, broadcasts and checks it live', async function () {
      const { device, calls } = phone([
        'angle-row-str_b',
        'broadcast-button',
        '^PhoneA$'
      ])
      await timed(device, calls, {
        cameraRowId: async () => 'str_b'
      }).kill(15)
      expect(
        calls
          .filter(call => call[0] !== 'hierarchy')
          .map(([name, arg]) => [name, arg])
      ).deep.equals([
        ['stopApp', { appId: 'app.teamstation.develop' }],
        ['sleep', 15_000],
        ['launchApp', { appId: 'app.teamstation.develop', stopApp: false }],
        ['openLink', { link: 'teamstation://games/g1?tab=watch' }],
        ['sleep', 2500],
        [
          'scrollUntilVisible',
          {
            element: { id: 'angle-row-str_b' },
            direction: 'DOWN',
            timeout: 30_000,
            centerElement: true
          }
        ],
        ['tapOn', { id: 'angle-row-str_b' }],
        ['assertVisible', { id: 'broadcast-button', timeout: 20_000 }],
        [
          'assertVisible',
          { id: 'camera-name', text: '^PhoneA$', timeout: 5000 }
        ],
        ['sleep', 1000],
        ['tapOn', { id: 'broadcast-button' }],
        [
          'assertVisible',
          { text: 'Press record to start stream', timeout: 3000 }
        ]
      ])
    })

    it('finds the camera row by its name without an id, through the app alone when it has a link opener', async function () {
      const { device, calls } = phone([
        'Cameras',
        'broadcast-button',
        '^PhoneA$'
      ])
      const opened: string[] = []
      await new PhonePublisher({
        device: device as never,
        appId: 'app.teamstation.develop',
        gameLink: 'teamstation://games/g1?tab=watch',
        angle: 'PhoneA',
        sleep: noSleep,
        openIn: async link => {
          opened.push(link)
        }
      }).kill(1)
      expect(opened).deep.equals(['teamstation://games/g1?tab=watch'])
      expect(calls).deep.include(['tapOn', { text: '^PhoneA$' }])
      expect(calls.some(call => call[0] === 'openLink')).equals(false)
    })

    it('says where a relaunch stopped: no Cameras section, no camera screen, another angle, no stream, or no way to stop the app', async function () {
      const failure = async (visible: string[]): Promise<string> => {
        const { device, calls } = phone(visible)
        return await timed(device, calls, { cameraRowId: async () => 'str_b' })
          .kill(1)
          .then(
            () => 'no failure',
            (e: unknown) => (e as Error).message
          )
      }
      const row = 'angle-row-str_b'
      expect(await failure([])).equals(
        "PhoneA: the game's Cameras section did not show"
      )
      expect(await failure([row])).equals(
        'PhoneA: the camera screen did not reopen'
      )
      expect(await failure([row, 'broadcast-button', '^PneA$'])).equals(
        'PhoneA: the camera reopened on a different angle'
      )
      expect(
        await failure([
          row,
          'broadcast-button',
          '^PhoneA$',
          'Press record to start stream'
        ])
      ).equals('PhoneA: the broadcast button did not start the stream')
      const { device } = fakeDevice({ stopApp: undefined })
      const stopless = new Proxy(device, {
        get: (target, name) =>
          name === 'stopApp'
            ? undefined
            : (target as unknown as Record<string | symbol, unknown>)[name]
      })
      expect(
        await publisher(stopless)
          .kill(1)
          .catch((e: unknown) => (e as Error).message)
      ).equals('PhoneA: this phone cannot stop its app')
    })

    it('cuts the upload for a while with the app open, and clears it before and after', async function () {
      const { device, calls } = fakeDevice()
      await timed(device, calls).dropNetwork(20)
      expect(calls).deep.equals([
        ['resetTrafficShape', undefined],
        ['setTrafficShape', UPLOAD_CUT],
        ['sleep', 20_000],
        ['resetTrafficShape', undefined]
      ])
      expect(UPLOAD_CUT).deep.equals({ lossPct: 100, direction: 'upload' })
    })

    it('slows the upload to 1.5 Mbit/s, 150 ms and 30 ms jitter, and clears it after', async function () {
      const { device, calls } = fakeDevice()
      await timed(device, calls).slowLink(60)
      expect(calls).deep.equals([
        ['resetTrafficShape', undefined],
        ['setTrafficShape', SLOW_UPLOAD],
        ['sleep', 60_000],
        ['resetTrafficShape', undefined]
      ])
      expect(SLOW_UPLOAD).deep.equals({
        mbit: 1.5,
        latencyMs: 150,
        jitterMs: 30,
        direction: 'upload'
      })
      await timed(device, calls).clearShape()
      expect(calls.at(-1)).deep.equals(['resetTrafficShape', undefined])
    })

    it('clears the shape when the wait fails, and blocks with SHAPING_GAP on a phone Mason cannot shape', async function () {
      const { device, calls } = fakeDevice()
      const failing = new PhonePublisher({
        device: device as never,
        appId: 'app.teamstation.develop',
        gameLink: 'teamstation://games/g1?tab=watch',
        angle: 'PhoneA',
        sleep: async () => {
          throw new Error('interrupted')
        },
        shaping: SHAPING
      })
      expect(
        await failing.slowLink(60).catch((e: unknown) => (e as Error).message)
      ).equals('interrupted')
      expect(calls.at(-1)).deep.equals(['resetTrafficShape', undefined])

      const unshaped = fakeDevice({
        resetTrafficShape: () => {
          throw new Error('no traffic shaper is configured for this device')
        }
      })
      const blocked = await publisher(unshaped.device)
        .dropNetwork(20)
        .catch((e: unknown) => e)
      expect(blocked).instanceOf(BlockedError)
      expect((blocked as Error).message.startsWith(SHAPING_GAP)).equals(true)

      const { device: bare } = fakeDevice()
      const commandless = new Proxy(bare, {
        get: (target, name) =>
          name === 'setTrafficShape'
            ? undefined
            : (target as unknown as Record<string | symbol, unknown>)[name]
      })
      expect(
        await publisher(commandless)
          .dropNetwork(1)
          .catch((e: unknown) => (e as Error).message)
      ).equals('PhoneA: this phone has no traffic shaping commands')
      const unhelped = new PhonePublisher({
        device: device as never,
        appId: 'app.teamstation.develop',
        gameLink: 'teamstation://games/g1?tab=watch',
        angle: 'PhoneA',
        sleep: noSleep
      })
      expect(
        await unhelped.clearShape().then(
          () => 'cleared',
          (e: unknown) => (e as Error).message
        )
      ).equals('PhoneA: this publisher was given no shaping helpers')
    })
  })
})
