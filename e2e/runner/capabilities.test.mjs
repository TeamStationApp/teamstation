import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  capabilitiesOf,
  LISTED_FEATURES,
  MASON_FEATURES,
  masonGap,
  matches,
  MEMORY_PROFILING,
  TV_PICTURE
} from './capabilities.mjs'
import { CLOUD_LACKS_FEATURES } from './cloud.mjs'
import { meshDevice } from './test/fakes.mjs'

/** A device as the Mason target lists it, with the listing's own fields. */
const listed = (id, options = {}, fields = {}) => ({
  ...meshDevice(id, options),
  ...fields
})

const role = (needs, name = 'tv') => ({ role: name, needs, simulator: 'never' })

describe("the streaming features: tv-picture, set by hand, and memory-profiling, from the Mason listing's field", () => {
  it('reads tv-picture from the configured features alone, and memory-profiling from memoryProfiling, true alone', () => {
    assert.equal(TV_PICTURE, 'tv-picture')
    assert.equal(MEMORY_PROFILING, 'memory-profiling')
    assert.deepEqual(LISTED_FEATURES, {
      trafficShaping: 'network-shaping',
      memoryProfiling: 'memory-profiling'
    })
    for (const feature of [TV_PICTURE, MEMORY_PROFILING])
      assert.ok(MASON_FEATURES.includes(feature), feature)
    const tv = listed(
      'TV1',
      { cls: 'apple-tv', features: ['tv-picture'] },
      { memoryProfiling: true }
    )
    assert.deepEqual(capabilitiesOf(tv), {
      class: 'apple-tv',
      features: ['tv-picture', 'memory-profiling']
    })
    assert.deepEqual(
      capabilitiesOf(
        listed('P1', { features: ['gpu'] }, { memoryProfiling: true })
      ).features,
      ['gpu', 'memory-profiling']
    )
    // Anything but true is not the feature.
    for (const value of [false, undefined, 'true', 1])
      assert.deepEqual(
        capabilitiesOf(
          listed('TV2', { cls: 'apple-tv' }, { memoryProfiling: value })
        ).features,
        []
      )
    // A tvPicture field in the listing says nothing of a capture card.
    assert.deepEqual(
      capabilitiesOf(listed('TV6', { cls: 'apple-tv' }, { tvPicture: true }))
        .features,
      []
    )
    // memory-profiling configured in features alone: not Mason's, so not had.
    assert.deepEqual(
      capabilitiesOf(
        listed('TV3', {
          cls: 'apple-tv',
          features: ['tv-picture', 'memory-profiling', 'gpu']
        })
      ).features,
      ['tv-picture', 'gpu']
    )
    // Both configured and listed: once.
    assert.deepEqual(
      capabilitiesOf(
        listed(
          'TV4',
          { cls: 'apple-tv', features: ['memory-profiling'] },
          { memoryProfiling: true }
        )
      ).features,
      ['memory-profiling']
    )
    assert.equal(matches(tv, ['apple-tv', 'tv-picture']), true)
    assert.equal(
      matches(listed('TV5', { cls: 'apple-tv' }), ['apple-tv', 'tv-picture']),
      false
    )
    // A cloud phone has neither.
    for (const feature of [TV_PICTURE, MEMORY_PROFILING])
      assert.ok(CLOUD_LACKS_FEATURES.includes(feature), feature)
  })

  it('blocks a role needing one no listed device has, naming the feature itself', () => {
    const plainTv = listed('TV1', { cls: 'apple-tv' })
    assert.equal(
      masonGap([role(['apple-tv', 'tv-picture'])], [plainTv], 'node-m'),
      'mason-gap:tv-picture: no physical apple-tv on the mesh has tv-picture (asked: node-m)'
    )
    // Tagged: no gap.
    const tagged = listed('TV2', { cls: 'apple-tv', features: ['tv-picture'] })
    assert.equal(
      masonGap([role(['apple-tv', 'tv-picture'])], [plainTv, tagged], 'node-m'),
      undefined
    )
    assert.equal(
      masonGap(
        [role(['ios-phone', 'memory-profiling'], 'phone')],
        [meshDevice('IPHONE1')],
        'node-m'
      ),
      'mason-gap:memory-profiling: no physical ios-phone on the mesh has memory-profiling (asked: node-m)'
    )
    // A role that needs both, on a mesh whose TV only has the card: the memory sampler is the gap.
    assert.equal(
      masonGap(
        [role(['apple-tv', 'tv-picture', 'memory-profiling'])],
        [tagged],
        'node-m'
      ),
      'mason-gap:memory-profiling: no physical apple-tv on the mesh has tv-picture and memory-profiling (asked: node-m)'
    )
    // Both: no gap.
    assert.equal(
      masonGap(
        [role(['apple-tv', 'tv-picture', 'memory-profiling'])],
        [
          listed(
            'TV3',
            { cls: 'apple-tv', features: ['tv-picture'] },
            { memoryProfiling: true }
          )
        ],
        'node-m'
      ),
      undefined
    )
  })
})
