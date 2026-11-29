import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenario, phoneWidthScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'avatar-photo-and-initials',
    'browser-without-webassembly',
    'chooser-cancel-and-failed-send',
    'compact-header-and-glass-scroll',
    'composition-capture',
    'copy-pin-and-own-delete',
    'dark-sweep',
    'duplicate-name-member-choice',
    'failed-reply-retries-once',
    'floating-pins-clear-target',
    'former-member-adult-and-size-denials',
    'hero-membership-and-mute',
    'keyboard-file-drop-and-delivery',
    'keyboard-open-controls-reachable',
    'large-text-sweep',
    'light-sweep',
    'list-identity-and-reachability',
    'list-pin-and-preview-keep-unread',
    'multiline-composer-and-keyboard',
    'one-then-zero-pins-restore-preferences',
    'outside-page-pin-retry-keeps-draft',
    'pin-deletion-hides-removed-text',
    'preference-failure-keeps-state',
    'read-only-and-locked-history',
    'reduced-motion-sweep',
    'reduced-transparency-sweep',
    'reply-focuses-before-typing',
    'reply-gesture-focuses-target',
    'spotlight-actions-and-dismissal',
    'tall-source-preview-bounded',
    'web-continuity-after-sign-out'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/phone-width-web',
  title:
    'The conversation checks in a phone-width browser window and on a touch screen',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatActionOverlay.tsx',
    'src/app/chat/ChatAnchoredMenu.tsx',
    'src/app/chat/ChatAttentionControl.tsx',
    'src/app/chat/ChatAvatar.tsx',
    'src/app/chat/ChatComposerRow*',
    'src/app/chat/ChatConversationIdentity.tsx',
    'src/app/chat/ChatCoreGate.tsx',
    'src/app/chat/ChatDropTarget*',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/ChatUnavailable.tsx',
    'src/app/chat/ChatViewport.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/ConversationMenu.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/MentionPicker.tsx',
    'src/app/chat/MessageActionOverlay.tsx',
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/NativeChatCrypto.ts',
    'src/app/chat/PinnedMessageSummary.tsx',
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/SwipeToReply.tsx',
    'src/app/chat/chatClipboard*',
    'src/app/chat/chatComposeModel.ts',
    'src/app/chat/chatFiles*',
    'src/app/chat/chatInteractionModel.ts',
    'src/app/chat/chatLayoutModel.ts',
    'src/app/chat/chatMentionsModel.ts',
    'src/app/chat/chatModel.ts',
    'src/app/chat/chatPinsModel.ts',
    'src/app/chat/chatSpotlightModel.ts',
    'src/app/chat/chatStyles.ts',
    'src/app/chat/chatTransparency*',
    'src/app/chat/engine/**',
    'src/app/chat/engine/links.ts',
    'src/app/chat/keyRecord.ts',
    'src/app/chat/keyStore*',
    'src/app/chat/thisDevice*',
    'src/app/chat/useChatVisualViewport.ts'
  ],
  stack: 'isolated',
  fixtures: ['conversation'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 60,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // The reaction picker opens under the floating tab bar at phone width,
  // covering its results.
  quarantine: {
    reason:
      'The reaction picker sits under the floating tab bar at phone width: TeamStationApp/teamstation#449',
    since: '2026-11-30',
    scenarios: [
      'copy-pin-and-own-delete-narrow',
      'keyboard-open-controls-reachable-narrow'
    ]
  },
  scenarios: {
    ...phoneWidthScenarios([
      'list-identity-and-reachability',
      'list-pin-and-preview-keep-unread',
      'avatar-photo-and-initials',
      'compact-header-and-glass-scroll',
      'multiline-composer-and-keyboard',
      'reply-focuses-before-typing',
      'failed-reply-retries-once',
      'reply-gesture-focuses-target',
      'hero-membership-and-mute',
      'preference-failure-keeps-state',
      'spotlight-actions-and-dismissal',
      'tall-source-preview-bounded',
      'copy-pin-and-own-delete',
      'keyboard-open-controls-reachable',
      'floating-pins-clear-target',
      'pin-deletion-hides-removed-text',
      'outside-page-pin-retry-keeps-draft',
      'one-then-zero-pins-restore-preferences',
      'duplicate-name-member-choice',
      'chooser-cancel-and-failed-send',
      'read-only-and-locked-history',
      'keyboard-file-drop-and-delivery',
      'former-member-adult-and-size-denials',
      'browser-without-webassembly',
      'light-sweep',
      'dark-sweep',
      'large-text-sweep',
      'reduced-motion-sweep',
      'reduced-transparency-sweep'
    ]),
    'multiline-composer-and-keyboard-320': checkScenario(
      'multiline-composer-and-keyboard',
      'web-320'
    ),
    'composition-capture-320': checkScenario('composition-capture', 'web-320'),
    'web-continuity-after-sign-out-narrow': checkScenario(
      'web-continuity-after-sign-out',
      'web-narrow'
    )
  }
})
