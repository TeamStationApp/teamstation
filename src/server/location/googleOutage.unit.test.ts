import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { unavailable } from '../../common/errors'
import {
  GOOGLE_OUTAGE_REPORT_MS,
  googleOutageReporter,
  reportGoogleUnavailable
} from './googleOutage'
import { GoogleUnavailable } from './googlePlaces'

describe('Google outage reports', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('reports the first outage at once, then none until five minutes have passed, across both lookups', () => {
    let clock = 1000
    const captured: Error[] = []
    const warned: string[] = []
    const report = googleOutageReporter({
      capture: error => captured.push(error),
      warn: line => warned.push(line),
      now: () => clock
    })
    report(
      'event map',
      new GoogleUnavailable('Map lookup is unavailable', 'timeout')
    )
    clock += GOOGLE_OUTAGE_REPORT_MS - 1
    report(
      'venue and address suggestions',
      new GoogleUnavailable('City lookup is unavailable', 'status 503')
    )
    expect(warned).deep.equals([
      'Google Places unavailable for event map: timeout'
    ])
    clock += 1
    report(
      'venue and address suggestions',
      new GoogleUnavailable('City lookup is unavailable', 'no answer')
    )
    expect(warned).deep.equals([
      'Google Places unavailable for event map: timeout',
      'Google Places unavailable for venue and address suggestions: no answer'
    ])
    expect(captured.map(error => error.message)).deep.equals(warned)
  })
  it('names a refused key by its status and route, and an error with no kind as unknown (3.harness-review.2)', () => {
    let clock = 1000
    const warned: string[] = []
    const report = googleOutageReporter({
      capture: () => {},
      warn: line => warned.push(line),
      now: () => clock
    })
    report(
      'event map',
      new GoogleUnavailable('City lookup is unavailable', 'status 403')
    )
    clock += GOOGLE_OUTAGE_REPORT_MS
    report('venue and address suggestions', unavailable('Place lookup'))
    expect(warned).deep.equals([
      'Google Places unavailable for event map: status 403',
      'Google Places unavailable for venue and address suggestions: unknown'
    ])
  })
  it('sends a new error with the line alone: no query, key or request goes with it', () => {
    const captured: Error[] = []
    const report = googleOutageReporter({
      capture: error => captured.push(error),
      warn: () => {}
    })
    const failure = Object.assign(
      new GoogleUnavailable('City lookup is unavailable', 'status 403'),
      {
        query: '1 Demo Way, Demo City',
        url: 'https://places.example.test/v1/places:searchText?key=placeholder'
      }
    )
    report('event map', failure)
    expect(captured).length(1)
    const [sent] = captured
    expect(sent).not.equals(failure)
    expect(sent).not.instanceOf(GoogleUnavailable)
    expect(sent.cause).equals(undefined)
    expect(sent).not.have.property('details')
    expect(sent.message).equals(
      'Google Places unavailable for event map: status 403'
    )
    // Nothing but the message and the stack it was made with.
    expect(Object.getOwnPropertyNames(sent).sort()).deep.equals([
      'message',
      'stack'
    ])
    expect(sent.stack).not.match(/Demo|placeholder|example\.test/)
  })
  it('warns on the console by default, and the server shares one reporter', () => {
    const warn = mock.method(console, 'warn', () => {})
    const report = googleOutageReporter({ capture: () => {} })
    report(
      'event map',
      new GoogleUnavailable('City lookup is unavailable', 'unreadable reply')
    )
    expect(warn.mock.calls.map(call => call.arguments)).deep.equals([
      ['Google Places unavailable for event map: unreadable reply']
    ])
    expect(reportGoogleUnavailable).a('function')
  })
})
