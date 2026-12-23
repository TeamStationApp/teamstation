import { expect } from 'chai'
import { describe, it } from 'mocha'

import { openApiDocument } from '../server/openapi'
import {
  asModelSettingsAnswer,
  asModelSettingsUpdate,
  asModelSettingValue,
  DEFAULT_MODEL_SLUG,
  defaultModelSettings,
  MODEL_SETTINGS,
  MODEL_SLUG_MAX,
  modelSettingLabel,
  modelSettingOf,
  modelSettingText
} from './modelSettings'

const [tess, context, recap] = MODEL_SETTINGS

describe('the model settings', function () {
  it('takes a slug of the letters a slug has, up to its length, trimmed', function () {
    for (const slug of [
      'claude-sonnet-5-6',
      'claude-sonnet-5-6-20261001',
      'claude-sonnet-5-6@20261001',
      'us.anthropic.claude-sonnet-5-6-v1:0',
      'a'.repeat(MODEL_SLUG_MAX)
    ])
      expect(asModelSettingValue(tess, ` ${slug} `)).equals(slug)
    for (const bad of [
      '',
      '   ',
      'claude sonnet',
      '-claude',
      'claude/sonnet',
      'a'.repeat(MODEL_SLUG_MAX + 1),
      5,
      null
    ])
      expect(() => asModelSettingValue(recap, bad), String(bad)).throws(
        'Game recap Anthropic model slug takes an Anthropic model slug, such as claude-sonnet-5-6'
      )
  })

  it('takes a whole context size from 100,000 to 1,000,000', function () {
    for (const size of [100_000, 200_000, 1_000_000])
      expect(asModelSettingValue(context, size)).equals(size)
    for (const bad of [99_999, 1_000_001, 150_000.5, '200000', Number.NaN])
      expect(() => asModelSettingValue(context, bad), String(bad)).throws(
        'AI chatbot context size in tokens (Tess) takes a whole number from 100,000 to 1,000,000'
      )
  })

  it('reads a field as typed, an empty one as the default', function () {
    expect(modelSettingOf(tess, '  ')).equals(null)
    expect(modelSettingOf(tess, ' claude-demo-1 ')).equals('claude-demo-1')
    expect(modelSettingOf(context, '')).equals(null)
    expect(modelSettingOf(context, '1,000,000')).equals(1_000_000)
    expect(modelSettingOf(context, '100000')).equals(100_000)
    expect(() => modelSettingOf(context, 'lots')).throws('takes a whole number')
    expect(modelSettingText(null)).equals('')
    expect(modelSettingText(200_000)).equals('200,000')
    expect(modelSettingText('claude-demo-1')).equals('claude-demo-1')
  })

  it('takes any of the settings to change, null for a default, and nothing else', function () {
    expect(asModelSettingsUpdate({})).deep.equals({})
    expect(
      asModelSettingsUpdate({ tessSlug: null, tessContextTokens: 100_000 })
    ).deep.equals({ tessSlug: null, tessContextTokens: 100_000 })
    expect(() => asModelSettingsUpdate({ tessModel: 'x' })).throws(
      'tessModel is not a model setting'
    )
    for (const bad of [null, 'x', ['tessSlug']])
      expect(() => asModelSettingsUpdate(bad)).throws('as an object')
  })

  it('reads an answer, leaving out a setting it does not know', function () {
    const answer = {
      settings: { tessSlug: 'claude-demo-1', tessContextTokens: null, more: 1 },
      defaults: { ...defaultModelSettings, more: 2 },
      unchecked: ['tessSlug', 'more']
    }
    expect(asModelSettingsAnswer(answer)).deep.equals({
      settings: {
        tessSlug: 'claude-demo-1',
        tessContextTokens: null,
        recapSlug: null
      },
      defaults: defaultModelSettings,
      unchecked: ['tessSlug']
    })
    expect(() =>
      asModelSettingsAnswer({ ...answer, unchecked: undefined })
    ).throws('as a list')
    expect(() => asModelSettingsAnswer({ ...answer, defaults: {} })).throws()
  })

  it('has a label, a default and an OpenAPI entry for every one', function () {
    expect(MODEL_SETTINGS.map(({ key }) => modelSettingLabel(key))).deep.equals(
      [
        'AI chatbot Anthropic model slug (Tess)',
        'AI chatbot context size in tokens (Tess)',
        'Game recap Anthropic model slug'
      ]
    )
    expect(defaultModelSettings).deep.equals({
      tessSlug: DEFAULT_MODEL_SLUG,
      tessContextTokens: 200_000,
      recapSlug: DEFAULT_MODEL_SLUG
    })
    const path = (openApiDocument('').paths as Record<string, any>)[
      '/node/model-settings'
    ]
    const update =
      path.put.requestBody.content['application/json'].schema.properties
    const read =
      path.get.responses[200].content['application/json'].schema.properties
    for (const setting of MODEL_SETTINGS) {
      expect(asModelSettingValue(setting, setting.default)).equals(
        setting.default
      )
      for (const schema of [
        update[setting.key],
        read.settings.properties[setting.key],
        read.defaults.properties[setting.key]
      ])
        expect(schema.description).includes(setting.label)
      expect(update[setting.key].type).includes('null')
      expect(read.defaults.properties[setting.key].type).not.includes('null')
    }
    expect(update.tessContextTokens).deep.include({
      minimum: 100_000,
      maximum: 1_000_000
    })
    expect(read.unchecked.items.enum).deep.equals(['tessSlug', 'recapSlug'])
  })
})
