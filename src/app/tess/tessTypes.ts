/**
 * Tess's shapes as the chat sees them: the conversation the server keeps for
 * the signed-in user, and the calls that read and change it. They are the
 * API client's own; this module names the parts the chat uses.
 *
 * Tool calls and tool results never reach the client. An assistant message
 * carries the changes it proposed, each as the server stored it, so the
 * table shows what will run rather than what the model said about it, and the
 * summary of her thinking and her steps, each labelled by the server.
 */
import type {
  TeamStationClient,
  TessAttachmentBody,
  TessChange,
  TessMessage
} from '../../common/api'

export type {
  TessChange,
  TessChangeDetail,
  TessConversation,
  TessMessage,
  TessScreen,
  TessStep,
  TessStepStatus,
  TessStreamEvent,
  TessUsageWeek
} from '../../common/api'

export type TessAttachmentRef = TessMessage['attachments'][number]
export type TessAttachmentKind = TessAttachmentRef['kind']
export type TessChangeStatus = TessChange['status']

/** A file on its way to the server: its bytes are base64. */
export type TessUpload = TessAttachmentBody

/**
 * The part of `TeamStationClient` the chat calls. Messages and confirms are
 * streamed, so the chat shows Tess's work as it happens, and either can be
 * stopped. A turn's changes are confirmed together, by one hold. What she asks
 * of the person's chats during either is answered by this app.
 */
export type TessApi = Pick<
  TeamStationClient,
  | 'tess'
  | 'streamTessMessage'
  | 'uploadTessAttachment'
  | 'streamTessConfirmAll'
  | 'stopTess'
  | 'answerTessChatAsk'
  | 'tessUsage'
>
