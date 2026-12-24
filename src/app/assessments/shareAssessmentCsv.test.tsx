import { strict as assert } from 'node:assert'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import { Share } from 'react-native'

import { shareAssessmentCsv as download } from './shareAssessmentCsv'
import { shareAssessmentCsv as share } from './shareAssessmentCsv.native'

const csv = '"Player","Throwing"\r\n"Sample athlete",4\r\n'
const title = 'Spring assessment'

describe('the assessment results CSV on each platform', () => {
  afterEach(() => {
    mock.restoreAll()
    mock.timers.reset()
  })

  it('downloads the exact CSV and releases the link after the download starts', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    const create = mock.method(URL, 'createObjectURL', () => 'blob:assessment')
    const revoke = mock.method(URL, 'revokeObjectURL', () => {})
    const click = mock.method(
      window.HTMLAnchorElement.prototype,
      'click',
      function (this: HTMLAnchorElement) {
        expect(this.isConnected).equals(true)
        expect(this.download).equals('assessment-results.csv')
        expect(this.href).equals('blob:assessment')
      }
    )
    await download(csv, title)
    expect(click.mock.callCount()).equals(1)
    expect(
      document.querySelector('[download="assessment-results.csv"]')
    ).equals(null)
    const [blob] = create.mock.calls[0].arguments
    assert(blob instanceof Blob)
    expect(blob.type).equals('text/csv;charset=utf-8')
    expect(await blob.text()).equals(csv)
    expect(revoke.mock.callCount()).equals(0)
    mock.timers.tick(60000)
    expect(revoke.mock.calls[0].arguments).deep.equals(['blob:assessment'])
  })

  it('sends the CSV and assessment title to the native share sheet', async () => {
    const native = mock.method(Share, 'share', async () => ({
      action: Share.sharedAction
    }))
    await share(csv, title)
    expect(native.mock.calls[0].arguments).deep.equals([
      { title, message: csv }
    ])
  })
})
