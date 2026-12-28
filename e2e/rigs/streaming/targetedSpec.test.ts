import { expect } from 'chai'
import { describe, it } from 'mocha'

import { normalizedNeeds } from '../../core/harness'
import { BlockedError } from '../../core/result'
import {
  type E2eSpec,
  type HarnessContext,
  specProblems
} from '../../core/spec'
import { needProblems, oldVocabularyProblems } from '../../core/validate'
import { basicScrub } from './basicSoak'
import { gapSeek, ownerPanel, streamCuts, tvCameras } from './targetedScenarios'
import {
  defineTargeted,
  MEMORY_BROWSER,
  STREAMING_BROWSER,
  targetedWatchers,
  watcherApps,
  watcherRoles
} from './targetedSpec'

const gapSeekSpec = (): ReturnType<typeof defineTargeted> =>
  defineTargeted({
    behaviour: 'gap-seek',
    scenario: 'paused',
    title: 'A paused seek into a hole',
    minutes: 15,
    covers: ['src/app/player/**'],
    steps: gapSeek,
    judge: () => {}
  })

describe('a targeted scenario as the suite runs it', function () {
  it('is one Chrome surface on the Mac with a real device for each other watcher, on a stack with the publisher', function () {
    const spec = gapSeekSpec()
    expect(specProblems(spec as unknown as E2eSpec)).deep.equals([])
    expect(needProblems(spec as unknown as E2eSpec)).deep.equals([])
    expect(oldVocabularyProblems(spec)).deep.equals([])
    expect(spec.id).equals('streaming/targeted/gap-seek')
    expect(spec.minutes).equals(15)
    expect(spec.stack).equals('isolated')
    expect(spec.exclusive).equals(true)
    expect(spec.fixtures).deep.equals([])
    expect(spec.services).deep.equals(['stream-publisher'])
    expect(spec.apps).deep.equals(['teamstation-ios', 'teamstation-android'])
    expect(spec.scenarioNeeds).equals(undefined)
    expect(Object.keys(spec.surfaces)).deep.equals(['web-chromium'])
    expect(spec.surfaces['web-chromium']).deep.equals({
      devices: [
        { role: 'iphone', needs: ['ios-phone'], simulator: 'never' },
        { role: 'android', needs: ['android-phone'], simulator: 'never' },
        { role: 'ipad', needs: ['ipad'], simulator: 'never' }
      ],
      browser: { role: 'browser', needs: ['video'] }
    })
    expect(Object.keys(spec.scenarios)).deep.equals(['paused'])
    const needs = normalizedNeeds(spec, 'paused')
    expect(needs.stack).equals('isolated')
    expect(needs.surfaces['web-chromium']!.browser!.placement).equals('mac')
  })

  it('gives each watcher its needs, and memory-profiling to a sampled app when the scenario samples memory', function () {
    const all = ['iphone', 'android', 'ipad', 'chrome', 'tv', 'safari'] as const
    expect(watcherRoles([...all])).deep.equals([
      { role: 'iphone', needs: ['ios-phone'], simulator: 'never' },
      { role: 'android', needs: ['android-phone'], simulator: 'never' },
      { role: 'ipad', needs: ['ipad'], simulator: 'never' },
      { role: 'tv', needs: ['apple-tv', 'tv-picture'], simulator: 'never' },
      { role: 'safari', needs: ['ios-phone'], simulator: 'never' }
    ])
    expect(watcherRoles([...all], { memory: true })).deep.equals([
      {
        role: 'iphone',
        needs: ['ios-phone', 'memory-profiling'],
        simulator: 'never'
      },
      {
        role: 'android',
        needs: ['android-phone', 'memory-profiling'],
        simulator: 'never'
      },
      { role: 'ipad', needs: ['ipad', 'memory-profiling'], simulator: 'never' },
      {
        role: 'tv',
        needs: ['apple-tv', 'tv-picture', 'memory-profiling'],
        simulator: 'never'
      },
      // Safari's memory is not sampled: the app's is.
      { role: 'safari', needs: ['ios-phone'], simulator: 'never' }
    ])
    // Chrome alone is the browser, with no device.
    expect(watcherRoles(['chrome'], { memory: true })).deep.equals([])
  })

  it('U22 needs devtools of the browser only when it samples memory with Chrome watching', function () {
    const browserOf = (
      watchers: Array<'chrome' | 'tv'>,
      memory?: boolean
    ): unknown =>
      defineTargeted({
        behaviour: 'x',
        scenario: 'y',
        title: 'Z',
        minutes: 1,
        covers: [],
        steps: {
          setup: { synthetic: ['SynthA'], watchers, memory },
          run: async () => {}
        },
        judge: () => {}
      }).surfaces['web-chromium']!.browser
    expect(browserOf(['chrome', 'tv'], true)).deep.equals({
      role: 'browser',
      needs: ['video', 'devtools']
    })
    expect(browserOf(['chrome', 'tv'], true)).equals(MEMORY_BROWSER)
    expect(browserOf(['tv'], true)).equals(STREAMING_BROWSER)
    expect(browserOf(['chrome'], false)).equals(STREAMING_BROWSER)
    expect(browserOf(['chrome'])).equals(STREAMING_BROWSER)
    expect(STREAMING_BROWSER.needs).deep.equals(['video'])
  })

  it('lists only the app kinds its watchers run', function () {
    expect(watcherApps(['chrome'])).deep.equals([])
    expect(watcherApps(['safari', 'chrome'])).deep.equals([])
    expect(watcherApps(['ipad', 'iphone'])).deep.equals(['teamstation-ios'])
    expect(watcherApps(['tv'])).deep.equals(['teamstation-tvos'])
    expect(
      watcherApps(['tv', 'safari', 'android', 'chrome', 'iphone'])
    ).deep.equals([
      'teamstation-ios',
      'teamstation-android',
      'teamstation-tvos'
    ])
  })

  it('switches its one scenario off for a known app bug, and leaves it on without one', function () {
    const off = {
      issue: 'https://github.com/TeamStationApp/teamstation/issues/631',
      reason: 'white tile'
    }
    const disabled = defineTargeted({
      behaviour: 'gap-seek',
      scenario: 'paused',
      title: 'A paused seek into a hole',
      minutes: 15,
      covers: ['src/app/player/**'],
      steps: gapSeek,
      disabled: off,
      judge: () => {}
    })
    expect(disabled.disabled).deep.equals({ paused: off })
    expect(normalizedNeeds(disabled).disabled).deep.equals({
      paused:
        'disabled: known app bug #631 (https://github.com/TeamStationApp/teamstation/issues/631): white tile'
    })
    expect(gapSeekSpec()).to.not.have.property('disabled')
  })

  it('declares a device-less owner, a TV, a memory-sampling soak and a shaped scenario', function () {
    const owner = defineTargeted({
      behaviour: 'owner-panel',
      scenario: 'unanswered-read',
      title: 'The owner panel',
      minutes: 6,
      covers: ['src/app/stream/**'],
      steps: ownerPanel,
      judge: () => {}
    })
    expect(owner.surfaces['web-chromium']).deep.equals({
      devices: [],
      browser: STREAMING_BROWSER
    })
    expect(owner.apps).deep.equals([])
    expect(
      normalizedNeeds(owner).surfaces['web-chromium']!.browser!.placement
    ).equals('mac')

    const cuts = defineTargeted({
      behaviour: 'stream-cuts',
      scenario: 'ladder-15min',
      title: 'Cuts',
      minutes: 30,
      covers: ['src/app/player/**'],
      steps: streamCuts(15, { fullLadders: 1 }),
      judge: () => {}
    })
    expect(
      cuts.surfaces['web-chromium']!.devices.map(role => role.role)
    ).deep.equals(['iphone', 'android', 'tv', 'safari'])
    expect(cuts.apps).deep.equals([
      'teamstation-ios',
      'teamstation-android',
      'teamstation-tvos'
    ])

    const soak = defineTargeted({
      group: 'basic',
      behaviour: 'four-synthetic',
      scenario: 'scrub',
      title: 'The basic soak',
      minutes: 35,
      covers: ['src/app/player/**'],
      steps: basicScrub({ minutes: 30 }),
      judge: () => {}
    })
    expect(soak.id).equals('streaming/basic/four-synthetic')
    expect(soak.surfaces['web-chromium']!.devices).deep.equals(
      watcherRoles(['iphone', 'android', 'tv', 'safari'], { memory: true })
    )

    const shaped = defineTargeted({
      behaviour: 'receiver-outage',
      scenario: '180s',
      title: 'An outage',
      minutes: 25,
      covers: ['src/app/player/**'],
      steps: gapSeek,
      scenarioNeeds: ['network-shaping'],
      judge: () => {}
    })
    expect(shaped.scenarioNeeds).deep.equals({ '180s': ['network-shaping'] })
    expect(needProblems(shaped as unknown as E2eSpec)).deep.equals([])
    expect(
      normalizedNeeds(shaped, '180s').surfaces['web-chromium']!.devices[0]
    ).deep.equals({
      role: 'iphone',
      needs: ['ios-phone', 'network-shaping'],
      simulator: 'never'
    })
  })

  it("keeps the watchers TARGETED_WATCHERS names, of the scenario's own", function () {
    const all: Array<'iphone' | 'android' | 'ipad' | 'chrome'> = [
      'iphone',
      'android',
      'ipad',
      'chrome'
    ]
    expect(targetedWatchers(all, {})).deep.equals(all)
    expect(targetedWatchers(all, { TARGETED_WATCHERS: ' ' })).deep.equals(all)
    expect(
      targetedWatchers(all, { TARGETED_WATCHERS: 'chrome, iphone,android' })
    ).deep.equals(['iphone', 'android', 'chrome'])
    // A watcher this scenario lacks is left out of it; an unknown one is refused.
    expect(
      targetedWatchers(all, { TARGETED_WATCHERS: 'tv,chrome' })
    ).deep.equals(['chrome'])
    expect(() => targetedWatchers(all, { TARGETED_WATCHERS: 'ipda' })).throws(
      'TARGETED_WATCHERS: no watcher "ipda" (there are iphone, android, ipad, chrome, tv, safari)'
    )
    // A spec defined under it needs only the devices, and the apps, it keeps.
    const before = process.env.TARGETED_WATCHERS
    process.env.TARGETED_WATCHERS = 'iphone,chrome'
    try {
      const spec = gapSeekSpec()
      expect(spec.surfaces['web-chromium']!.devices).deep.equals([
        { role: 'iphone', needs: ['ios-phone'], simulator: 'never' }
      ])
      expect(spec.apps).deep.equals(['teamstation-ios'])
      process.env.TARGETED_WATCHERS = 'ipda'
      expect(gapSeekSpec).throws('TARGETED_WATCHERS: no watcher "ipda"')
    } finally {
      if (before == null) delete process.env.TARGETED_WATCHERS
      else process.env.TARGETED_WATCHERS = before
    }
  })

  it('needs an Apple TV whose picture Mason gives for the TV, and runs the scenario on the attached stack', async function () {
    const judged: unknown[] = []
    const spec = defineTargeted({
      behaviour: 'tv',
      scenario: 'four-cameras',
      title: 'The TV with four cameras',
      minutes: 20,
      covers: ['src/app/tv/**'],
      steps: tvCameras,
      judge: outcome => {
        judged.push(outcome)
      }
    })
    expect(spec.surfaces['web-chromium']!.devices).deep.equals([
      { role: 'tv', needs: ['apple-tv', 'tv-picture'], simulator: 'never' }
    ])
    expect(spec.apps).deep.equals(['teamstation-tvos'])
    // Without an attached stack the runner's world blocks the run at once.
    const error = await spec.scenarios['four-cameras']({
      stack: {}
    } as unknown as HarnessContext).then(
      () => undefined,
      (reason: unknown) => reason as Error
    )
    expect(error).instanceOf(BlockedError)
    expect(error!.message).contains('--stack-handle <file>')
    // A run that never got going is not judged.
    expect(judged).deep.equals([])
  })
})
