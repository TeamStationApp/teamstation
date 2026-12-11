import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { HttpError, unavailable } from '../../common/errors'
import {
  GOOGLE_OUTAGE_REPORT_MS,
  googleOutageReporter,
  reportGoogleUnavailable
} from './googleOutage'

describe('Google outage reports', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('reports the first outage at once, then none until five minutes have passed', () => {
    let clock = 1000
    const captured: Error[] = []
    const warned: string[] = []
    const report = googleOutageReporter({
      capture: error => captured.push(error),
      warn: line => warned.push(line),
      now: () => clock
    })
    report(unavailable('City lookup is unavailable'))
    clock += GOOGLE_OUTAGE_REPORT_MS - 1
    report(unavailable('Place lookup is unavailable'))
    expect(warned).deep.equals([
      'Google Places is unavailable: City lookup is unavailable'
    ])
    clock += 1
    report(unavailable('Map lookup is unavailable'))
    expect(warned).deep.equals([
      'Google Places is unavailable: City lookup is unavailable',
      'Google Places is unavailable: Map lookup is unavailable'
    ])
    expect(captured.map(error => error.message)).deep.equals(warned)
  })
  it('sends a new error with the message alone: no query, key or request goes with it', () => {
    const captured: Error[] = []
    const report = googleOutageReporter({
      capture: error => captured.push(error),
      warn: () => {}
    })
    const failure = new HttpError('unavailable', 'City lookup is unavailable', {
      query: '1 Demo Way, Demo City',
      url: 'https://places.example.test/v1/places:searchText?key=placeholder'
    })
    report(failure)
    expect(captured).length(1)
    const [sent] = captured
    expect(sent).not.equals(failure)
    expect(sent).not.instanceOf(HttpError)
    expect(sent.cause).equals(undefined)
    expect(sent).not.have.property('details')
    expect(sent.message).equals(
      'Google Places is unavailable: City lookup is unavailable'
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
    report(unavailable('City lookup is unavailable'))
    expect(warn.mock.calls.map(call => call.arguments)).deep.equals([
      ['Google Places is unavailable: City lookup is unavailable']
    ])
    expect(reportGoogleUnavailable).a('function')
  })
})
