import { expect } from 'chai'
import { describe, it } from 'mocha'

import { migration130RefreshNotices } from './130refreshNotices'
import { migration133BadgeNoticesHold } from './133badgeNoticesHold'

const FUNCTIONS = [
  'group_requests_user_notices',
  'group_request_sides_user_notices',
  'notification_events_user_notices'
]

/** A trigger function's body, between its `as $$` and its `$$;`. */
function bodyOf(statements: string, name: string): string {
  const at = statements.search(
    new RegExp(`create (or replace )?function ${name}\\(\\) returns trigger`)
  )
  expect(at, `${name} in the migration`).to.be.at.least(0)
  const start = statements.indexOf('$$\n', at) + 3
  return statements.slice(start, statements.indexOf('\n$$;', start))
}

const HOLD = `  if current_setting('teamstation.badge_notices_held', true) = 'on' then
    return null;
  end if;
`

describe('133: holding the bell notices in the trigger functions', function () {
  it('puts the hold first in each of 130’s three bodies, and down puts 130’s bodies back as they were', function () {
    for (const name of FUNCTIONS) {
      const original = bodyOf(migration130RefreshNotices.up, name)
      expect(original.startsWith('begin\n')).equals(true)
      expect(bodyOf(migration133BadgeNoticesHold.up, name)).equals(
        `begin\n${HOLD}${original.slice('begin\n'.length)}`
      )
      expect(bodyOf(migration133BadgeNoticesHold.down, name)).equals(original)
    }
  })

  it('replaces functions only, so it takes no lock on a table a writer holds', function () {
    for (const statements of [
      migration133BadgeNoticesHold.up,
      migration133BadgeNoticesHold.down
    ]) {
      expect(statements).not.match(/\btrigger\s+\w+\s+(after|before)\b/i)
      expect(statements).not.match(/\b(lock|alter)\s+table\b/i)
      expect(statements.match(/create or replace function/g)).to.have.length(
        FUNCTIONS.length
      )
    }
  })
})
