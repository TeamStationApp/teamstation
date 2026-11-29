import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  CHAT_COVERS,
  membersFixture,
  openWeb,
  read,
  WEB_SURFACE,
  webChat
} from './webChat'

/**
 * A conversation's pin, mute and manual unread, and its pinned messages, are
 * one person's own: another member never receives them, a nonmember is
 * denied, and another browser of the same person reloads them.
 */
async function preferencesAndPinsPerPerson(ctx: HarnessContext): Promise<void> {
  const chat = await webChat(ctx)
  try {
    const fixture = await membersFixture(chat)
    const size = { width: 1440, height: 1000 }
    const primary = await openWeb(ctx, chat, 'Hc', size, '/chat')
    const peer = await openWeb(ctx, chat, 'Hs', size, '/chat')
    const preamble = `
    const api = ${scriptLiteral(chat.api)};
    const id = ${scriptLiteral(fixture.conversationId)};
    const message = ${scriptLiteral(fixture.originalId)};
    async function request(method, path, body) {
      const response = await fetch(api + path, {method, credentials:'include', headers: body == null ? {} : {'Content-Type':'application/json'}, ...(body == null ? {} : {body: JSON.stringify(body)})});
      if (!response.ok) throw new Error(method + ' ' + path + ': ' + response.status);
      return await response.json();
    }
    function check(value, message) { if (!value) throw new Error(message); }
    const path = '/chat/conversations/' + encodeURIComponent(id);
  `
    // The owner's personal state, its stale-read protection and its pins.
    const owner = await read(
      primary.m,
      `${preamble}
      const before = (await request('GET','/chat/conversations')).find(chat=>chat.id===id);
      check(before != null, 'Fixture conversation missing');
      window.chatUiRestorePreferences = before.preferences;
      window.chatUiReadCursors = await request('GET', path + '/reads');
      const changed = await request('PATCH',path+'/preferences',{pinned:true,muted:true,manualUnread:true});
      const next = await request('PATCH',path+'/preferences',{manualUnread:true});
      check(next.manualUnreadRevision === changed.manualUnreadRevision + 1, 'Unread revision did not advance');
      check(JSON.stringify(await request('GET',path+'/reads'))===JSON.stringify(window.chatUiReadCursors),'Preference-only writes changed public read cursors');
      await request('PUT',path+'/read',{seq:before.lastSeq,clearManualUnreadRevision:changed.manualUnreadRevision});
      const listed=(await request('GET','/chat/conversations')).find(chat=>chat.id===id);
      check(listed.preferences.pinned && listed.preferences.muted && listed.preferences.manualUnread, 'Personal state or stale-read protection missing');
      check(listed.lastPostAt === before.lastPostAt, 'Preferences changed recency');
      const pins=await request('PUT',path+'/pins/'+encodeURIComponent(message));
      check(pins.some(pin=>pin.messageId===message),'Pin was not saved');
      await request('PUT',path+'/pins/'+encodeURIComponent(message));
      check((await request('GET',path+'/pins')).filter(pin=>pin.messageId===message).length===1,'Pin not idempotent');
      return JSON.stringify({personalState:true,staleReadPreserved:true,publicReceiptsUnchanged:true,pinSavedOnce:true});
    `
    )
    assert.deepEqual(owner, {
      personalState: true,
      staleReadPreserved: true,
      publicReceiptsUnchanged: true,
      pinSavedOnce: true
    })
    // Another member receives none of it; a nonmember is denied.
    const other = await read(
      peer.m,
      `${preamble}
      const listed=(await request('GET','/chat/conversations')).find(chat=>chat.id===id);
      check(listed != null && !listed.preferences.pinned && !listed.preferences.muted && !listed.preferences.manualUnread,'Another user received personal preferences');
      check(!(await request('GET',path+'/pins')).some(pin=>pin.messageId===message),'Another user received personal pin');
      const denied=await fetch(api+'/chat/conversations/not-a-fixture/pins',{credentials:'include'});
      check(denied.status===404,'Nonmember access not denied');
      return JSON.stringify({otherUserIsolated:true,nonmemberDenied:true});
    `
    )
    assert.deepEqual(other, { otherUserIsolated: true, nonmemberDenied: true })
    // The same person's other signed-in document reloads it.
    await primary.m.openTab({
      url: `${chat.origin}/chat`,
      tabLabel: 'same-user-client'
    })
    const sameUser = await read(
      primary.m,
      `${preamble}
      const listed=(await request('GET','/chat/conversations')).find(chat=>chat.id===id);
      check(listed.preferences.pinned && listed.preferences.muted && listed.preferences.manualUnread,'Same-user client did not reload personal state');
      check((await request('GET',path+'/pins')).some(pin=>pin.messageId===message),'Same-user client did not reload pins');
      await request('PUT',path+'/read',{seq:listed.lastSeq,clearManualUnreadRevision:listed.preferences.manualUnreadRevision});
      check(!(await request('GET','/chat/conversations')).find(chat=>chat.id===id).preferences.manualUnread,'Matching read did not clear unread');
      await request('DELETE',path+'/pins/'+encodeURIComponent(message));
      await request('DELETE',path+'/pins/'+encodeURIComponent(message));
      await request('PATCH',path+'/preferences',{pinned:false,muted:false,manualUnread:false});
      return JSON.stringify({sameUserPersisted:true,matchingReadCleared:true,unpinIdempotent:true,fixturePresentationRestored:true});
    `
    )
    assert.deepEqual(sameUser, {
      sameUserPersisted: true,
      matchingReadCleared: true,
      unpinIdempotent: true,
      fixturePresentationRestored: true
    })
  } finally {
    await chat.stop()
  }
}

export default defineHarness({
  id: 'messaging/web-chat/personal-state',
  title:
    'A conversation’s pin, mute, unread and pinned messages are each person’s own',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/server/chat/preferences.ts',
    'src/server/routes/chat*.ts'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: WEB_SURFACE,
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'preferences-and-pins-per-person': preferencesAndPinsPerPerson }
})
