import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  containing,
  controlCss,
  cssString,
  fieldCss,
  holdsText,
  lastPathPart,
  monthSteps,
  signInCode,
  wheelSteps
} from './creationWebLogic'

describe('creation web logic', function () {
  it('quotes a CSS value, escaping backslashes and quotes', function () {
    expect(cssString('Demo Hawks')).equals('"Demo Hawks"')
    expect(cssString('Say "hi" \\ bye')).equals('"Say \\"hi\\" \\\\ bye"')
  })

  it('finds a control by its whole name and role, on the top screen when asked', function () {
    expect(controlCss('Save', 'button', false)).equals(
      '[role="button"][aria-label="Save"]'
    )
    expect(controlCss('Schedule', 'tab', true)).equals(
      '[data-scene-role="top"] [role="tab"][aria-label="Schedule"]'
    )
  })

  it('finds a text field or text area by its label', function () {
    expect(fieldCss('Team name')).equals(
      ':is(input, textarea)[aria-label="Team name"]'
    )
  })

  it('reads the id a screen address ends in', function () {
    expect(lastPathPart('https://stack.test/notifications/inv_abc')).equals(
      'inv_abc'
    )
    expect(lastPathPart('/notifications/inv_abc/?tab=x#y')).equals('inv_abc')
    expect(() => lastPathPart('https://stack.test/')).to.throw('no path')
  })

  it('counts the months between two dates, either way', function () {
    expect(monthSteps('2027-03-15', '2029-07-01')).equals(28)
    expect(monthSteps('2029-07-01', '2029-05-31')).equals(-2)
    expect(monthSteps('2029-07-01', '2029-07-30')).equals(0)
    expect(() => monthSteps('July', '2029-07-01')).to.throw('not a YYYY-MM-DD')
  })

  it('sets the time wheels for a 24-hour time', function () {
    expect(wheelSteps('18:30')).deep.equals({
      hour: 'Hour 06',
      minute: 'Minute 30',
      period: 'Period PM',
      shown: '6:30 PM'
    })
    expect(wheelSteps('00:05')).deep.equals({
      hour: 'Hour 12',
      minute: 'Minute 05',
      period: 'Period AM',
      shown: '12:05 AM'
    })
    expect(wheelSteps('12:00').shown).equals('12:00 PM')
    expect(wheelSteps('9:15').hour).equals('Hour 09')
    expect(() => wheelSteps('noon')).to.throw('not an HH:MM')
    expect(() => wheelSteps('24:00')).to.throw('wheels')
    expect(() => wheelSteps('10:07')).to.throw('wheels')
  })

  it('reads the newest sign-in code, and nothing from other mail', function () {
    expect(
      signInCode([
        { subject: '123456 is your TeamStation sign-in code' },
        { subject: 'Babe Ruth has invited you to watch Demo Hawks' },
        { subject: '654321 is your TeamStation sign-in code' }
      ])
    ).equals('654321')
    expect(
      signInCode([{ subject: 'Babe Ruth has invited you to watch Demo Hawks' }])
    ).equals(undefined)
    expect(signInCode([])).equals(undefined)
  })

  it('matches a name holding text, its metacharacters taken literally', function () {
    expect(containing('Pending')).equals('.*Pending.*')
    expect(containing('Leave Demo Regular?')).equals(
      '.*Leave Demo Regular[?].*'
    )
    expect(containing('a.b (c) ^d')).equals('.*a[.]b [(]c[)] \\^d.*')
    expect(
      new RegExp(containing('vs. Demo Eagles')).test('Accept x vs. Demo Eagles')
    ).equals(true)
    expect(
      new RegExp(containing('vs. Demo Eagles')).test('vsX Demo Eagles')
    ).equals(false)
  })

  it('finds text on a page in any case', function () {
    expect(holdsText('Your Home and more', 'your home')).equals(true)
    expect(holdsText('Your Home', 'Declined')).equals(false)
    expect(holdsText(null, 'Declined')).equals(false)
  })
})
