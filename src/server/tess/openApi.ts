/**
 * Tess's routes in the API document: the caller's conversation with her,
 * their attachments, the changes she proposes, and their weekly usage.
 */

const change = {
  type: 'object',
  required: ['id', 'summary', 'method', 'path', 'body', 'status'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    summary: {
      type: 'string',
      description: "Tess's own sentence for what the change does"
    },
    method: { type: 'string', enum: ['POST', 'PUT', 'PATCH', 'DELETE'] },
    path: {
      type: 'string',
      description:
        'What the server runs on confirmation, below /api/v1, as stored: show this rather than the summary'
    },
    body: {
      description:
        'The JSON body it runs with, or null. A chat message is not in it but in `chat`. A `code` or an `apiKey` in it is `[hidden]`, and a whole game posted from an attached file is `{"plays": "312 plays"}`'
    },
    status: {
      type: 'string',
      enum: ['pending', 'running', 'done', 'failed', 'expired', 'unknown'],
      description:
        'unknown: it began to run and the server gave no answer to it in time, or lost it; whether it happened has to be checked'
    },
    expiresAt: {
      type: 'string',
      format: 'date-time',
      description:
        "On a pending change: when it expires unconfirmed, by the server's clock. Absent otherwise"
    },
    retryAfterSec: {
      type: 'integer',
      minimum: 1,
      description:
        'Seconds to wait before confirming a pending change again after admission refused its write'
    },
    expiresInMs: {
      type: 'integer',
      minimum: 0,
      description:
        'On a pending change: how long it has left, in milliseconds, as of this answer, after which it no longer waits for a hold. A client counts from when it received it, never comparing expiresAt with its own clock. Absent otherwise'
    },
    chat: {
      type: 'object',
      description:
        "On a change to a chat, which the caller's app seals and sends itself once it is confirmed: what it does",
      required: ['conversationId', 'action'],
      properties: {
        conversationId: { type: 'string' },
        action: { type: 'string', enum: ['send', 'edit', 'delete', 'react'] },
        messageId: {
          type: 'string',
          description: 'The message it edits, deletes or reacts to'
        },
        text: {
          type: 'string',
          description:
            'The message, its new wording or the emoji. Gone once the change ends'
        }
      }
    },
    openSides: {
      type: 'integer',
      minimum: 1,
      maximum: 2,
      description:
        "On a pending change that is the first scoring write on a game whose team is TBD: how many of the game's sides it gives a placeholder team named TBD, after which their teams cannot be chosen. A client says so before it takes a hold, and names open-sides-v1 in x-teamstation-scoring as it confirms. Absent otherwise"
    },
    notKept: {
      type: 'boolean',
      description:
        'True on an ended change proposed after Tess read a chat: its body, which might quote a message, is no longer kept. Absent otherwise'
    },
    details: {
      type: 'array',
      description:
        "What it sets in plain words, in Tess's order: a table's columns and this change's row. Absent when she gave none",
      maxItems: 8,
      items: {
        type: 'object',
        required: ['label', 'value'],
        properties: {
          label: { type: 'string', maxLength: 40 },
          value: { type: 'string', maxLength: 120 }
        }
      }
    }
  }
}

const message = {
  type: 'object',
  required: ['id', 'role', 'text', 'attachments', 'changes', 'createdAt'],
  properties: {
    id: { type: 'string' },
    role: { type: 'string', enum: ['user', 'assistant'] },
    text: {
      type: 'string',
      description:
        'Chat Markdown. Tess\'s may hold HTML tables and SVG charts, app links and path links titled "path"'
    },
    attachments: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'kind', 'described'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          kind: { type: 'string', enum: ['image', 'csv', 'text', 'markdown'] },
          described: {
            type: 'boolean',
            description:
              'Its bytes were replaced by a description when the conversation was compacted'
          }
        }
      }
    },
    changes: { type: 'array', items: change },
    createdAt: { type: 'string', format: 'date-time' },
    clientId: {
      type: 'string',
      description: "On a message of the person's, the clientId it was sent with"
    },
    thinking: {
      type: 'string',
      description:
        "On Tess's reply, the summaries of her thinking, joined; absent when she showed none"
    },
    stopped: {
      type: 'boolean',
      description:
        "On Tess's reply, true when the person stopped her before she finished it; its text is what was stored before the stop. Absent otherwise"
    },
    notKept: {
      type: 'boolean',
      description:
        "On Tess's reply, true when she read a chat for it: what she wrote from then on might quote a message and is not kept. Its text is what she wrote before. Absent otherwise"
    },
    steps: {
      type: 'array',
      description:
        "On Tess's reply, each tool call she made, in order, labelled by the server (never its path or query); absent when she made none",
      items: {
        type: 'object',
        required: ['label', 'status'],
        properties: {
          label: { type: 'string' },
          status: { type: 'string', enum: ['done', 'failed'] },
          conversationId: {
            type: 'string',
            description: 'On a step that read a chat: which'
          }
        }
      }
    }
  }
}

const messages = {
  type: 'object',
  required: ['messages'],
  properties: { messages: { type: 'array', items: message } }
}

const json = (schema: unknown): unknown => ({
  'application/json': { schema }
})

/** Set by an app that answers `chatAsk` events. */
const chatFlag = {
  type: 'boolean',
  description:
    "Whether this client answers the `chatAsk` events of its stream, which are how Tess reads and writes the caller's encrypted chats"
}

/** A turn streamed, as `Accept: text/event-stream` asks. */
const eventStream = (done: string): unknown => ({
  'text/event-stream': {
    schema: {
      type: 'string',
      description:
        'Server-sent events, each `event: <type>` with its JSON as `data`: ' +
        '`stored` ({messages, change?}) once the message, or the ' +
        'confirmation, is stored; `thinking` and `text` ({delta}), pieces of ' +
        "the summary of her thinking and of her text, a later block's " +
        'starting on a new paragraph; `step` ({id, label, status: ' +
        'running|done|failed, conversationId?}) as each tool call starts and ' +
        'ends; `chatAsk` ({id, publicKey, ask}), to a client that sent ' +
        "`chat`, for something to do with the caller's chats, to be " +
        'answered within 30 seconds with ' +
        '`POST /me/tess/chat-asks/{askId}/answer`; then ' +
        `\`done\` (${done}) or \`error\` ({status, code, message, details?, ` +
        'kept}: the status and body the request would have failed with, ' +
        'and whether the message, or the confirmation, is still stored; ' +
        'one Tess failed to answer before storing anything of her answer is ' +
        'taken back, with its changes pending again). A ' +
        '`: keep-alive` comment comes every 15 seconds. A refusal before ' +
        'the turn begins (400, 401, 403, 404, 409, 413, 415) is answered ' +
        'as JSON with its status, whatever the request accepts.'
    }
  }
})

export function tessPaths(errorResponse: unknown): Record<string, unknown> {
  const refusals = {
    401: errorResponse,
    403: errorResponse,
    503: errorResponse
  }
  return {
    '/me/tess': {
      get: {
        summary: "The caller's conversation with Tess",
        description:
          'One conversation per person. Tool calls and their results are not ' +
          "shown; Tess's messages of one turn show as one reply, with each " +
          'change she proposed and its plain-language details. A machine ' +
          'token gets 403; with no Tess on the server, 503.',
        security: [{ bearer: [] }],
        responses: {
          200: {
            description: 'The conversation and its size in tokens',
            content: json({
              type: 'object',
              required: ['available', 'messages', 'contextTokens', 'answering'],
              properties: {
                available: { type: 'boolean' },
                messages: { type: 'array', items: message },
                contextTokens: {
                  type: 'integer',
                  description:
                    "The size of the last request and its answer; above the configured model's threshold the conversation is compacted"
                },
                answering: {
                  type: 'boolean',
                  description:
                    'Tess is answering a message or a confirmed change now. A client whose send lost its answer reads again until this is false, then looks for its clientId'
                },
                turnClientId: {
                  type: 'string',
                  description:
                    'While Tess is answering: the clientId the running message or confirm was sent with, for POST /me/tess/stop to name. Absent otherwise, and for a turn sent without one'
                }
              }
            })
          },
          ...refusals
        }
      }
    },
    '/me/tess/messages': {
      post: {
        summary: 'Say something to Tess, and get her answer',
        description:
          'Stores the message, expires the changes the caller has not ' +
          'confirmed, and answers once Tess has: the new message and every ' +
          'message after it. `attachmentIds` names up to 5 of the ' +
          "caller's uploads. `screen` is the page beside the chat, sent by a " +
          'wide screen only. The conversation is compacted first when it ' +
          'needs to be. A message whose attachments would take it above ' +
          "the model's context window, with room for her answer, is " +
          'refused with 413: the message is not kept, and its attachments ' +
          'are, to be sent again without the one too large. A model ' +
          'failure is 503, and a message Tess had not begun to answer is ' +
          'then not kept either. While she is still answering an earlier ' +
          'message or a confirmed change, it is 409. With `Accept: ' +
          'text/event-stream` her turn is streamed as it happens.',
        security: [{ bearer: [] }],
        requestBody: {
          required: true,
          content: json({
            type: 'object',
            required: ['text'],
            properties: {
              text: { type: 'string', maxLength: 20000 },
              attachmentIds: {
                type: 'array',
                maxItems: 5,
                items: { type: 'string', format: 'uuid' }
              },
              screen: {
                type: 'object',
                required: ['path', 'title'],
                properties: {
                  path: { type: 'string' },
                  title: { type: 'string' },
                  stack: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['path', 'title'],
                      properties: {
                        path: { type: 'string' },
                        title: { type: 'string' }
                      }
                    }
                  }
                }
              },
              clientId: {
                type: 'string',
                pattern: '^[A-Za-z0-9_-]{1,64}$',
                description:
                  "The client's id for the message, shown on it in the conversation"
              },
              chat: chatFlag
            }
          })
        },
        responses: {
          200: {
            description: 'The new messages',
            content: {
              ...(json(messages) as object),
              ...(eventStream('the same body as the JSON answer') as object)
            }
          },
          400: errorResponse,
          409: errorResponse,
          413: errorResponse,
          ...refusals
        }
      }
    },
    '/me/tess/attachments': {
      post: {
        summary: 'Upload a file for a message to Tess',
        description:
          'PNG, JPEG, GIF or WebP pictures up to 3.75 MB (5 MB of base64, ' +
          'the most the model takes), and CSV, TSV, plain text ' +
          'or Markdown up to 1 MB of UTF-8, in base64. JSON is read as ' +
          'plain text, and an object with a `plays` list is a whole game Tess ' +
          'can post. With no media type the kind is read from a .csv, .tsv, .txt, ' +
          '.json or .md name. A picture must be ' +
          'the image it says it is. The body may be up to 8 MB. Uploads ' +
          'no message names are held for one: up to 25 MB a person, past ' +
          'which an upload is 413, and each for a day, after which it is ' +
          'cleared.',
        security: [{ bearer: [] }],
        requestBody: {
          required: true,
          content: json({
            type: 'object',
            required: ['name', 'data'],
            properties: {
              name: { type: 'string' },
              mediaType: { type: 'string' },
              data: { type: 'string', contentEncoding: 'base64' }
            }
          })
        },
        responses: {
          201: {
            description: 'The stored file, as a message names it',
            content: json({
              type: 'object',
              required: ['id', 'name', 'kind'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                kind: {
                  type: 'string',
                  enum: ['image', 'csv', 'text', 'markdown']
                }
              }
            })
          },
          400: errorResponse,
          413: errorResponse,
          415: errorResponse,
          ...refusals
        }
      }
    },
    '/me/tess/changes/{changeId}/confirm': {
      post: {
        summary: 'Run a change Tess proposed',
        description:
          'Runs the stored request once, with the caller’s own credentials ' +
          'and permissions, then has Tess report what the server answered. ' +
          "Another person's change is 404; one that is not pending, or has " +
          'expired (30 minutes, or the caller’s next message), is 409, as ' +
          'is a second confirm of the same change, and any confirm while ' +
          'Tess is still answering, which does not run it. A change still ' +
          'running a minute after it was confirmed was lost mid-run: it ' +
          'shows as unknown, and is not run again. With `Accept: ' +
          "text/event-stream` Tess's report is streamed as it happens. " +
          '`clientId` names the turn, for `POST /me/tess/stop`, which stops ' +
          'only the report: the change has run. A change to a chat is made ' +
          'by the app that confirms it, so it needs `chat` and a stream: ' +
          'without them it is 409 and stays pending.',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'changeId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        requestBody: {
          required: false,
          content: json({
            type: 'object',
            properties: {
              clientId: {
                type: 'string',
                pattern: '^[A-Za-z0-9_-]{1,64}$',
                description: "The client's id for this turn"
              },
              chat: chatFlag
            }
          })
        },
        responses: {
          200: {
            description: "The change as it ended, and Tess's report",
            content: {
              ...(json({
                type: 'object',
                required: ['change', 'messages'],
                properties: {
                  change,
                  messages: { type: 'array', items: message }
                }
              }) as object),
              ...(eventStream('the same body as the JSON answer') as object)
            }
          },
          404: errorResponse,
          409: errorResponse,
          ...refusals
        }
      }
    },
    '/me/tess/changes/confirm': {
      post: {
        summary: "Run a reply's changes, confirmed together",
        description:
          'Runs the changes one hold confirmed, in the order given, each ' +
          'once, with the caller’s own credentials and permissions, then has ' +
          'Tess report on them all at once. The batch is checked whole ' +
          'first and nothing runs unless every change is the caller’s ' +
          '(else 404) and still pending (else 409, as is any confirm while ' +
          'Tess is still answering). One change failing does not stop the ' +
          "rest. With `Accept: text/event-stream` Tess's report is streamed " +
          'as it happens, its `stored` event carrying `changes`. `clientId` ' +
          'names the turn, for `POST /me/tess/stop`, which stops only the ' +
          'report: the changes have run. With a change to a chat among them, ' +
          'the batch needs `chat` and a stream, or it is 409 whole.',
        security: [{ bearer: [] }],
        requestBody: {
          required: true,
          content: json({
            type: 'object',
            required: ['changeIds'],
            properties: {
              changeIds: {
                type: 'array',
                minItems: 1,
                maxItems: 50,
                items: { type: 'string', format: 'uuid' }
              },
              clientId: {
                type: 'string',
                pattern: '^[A-Za-z0-9_-]{1,64}$',
                description: "The client's id for this turn"
              },
              chat: chatFlag
            }
          })
        },
        responses: {
          200: {
            description: "Each change as it ended, and Tess's report",
            content: {
              ...(json({
                type: 'object',
                required: ['changes', 'messages'],
                properties: {
                  changes: { type: 'array', items: change },
                  messages: { type: 'array', items: message }
                }
              }) as object),
              ...(eventStream('the same body as the JSON answer') as object)
            }
          },
          400: errorResponse,
          404: errorResponse,
          409: errorResponse,
          ...refusals
        }
      }
    },
    '/me/tess/chat-asks/{askId}/answer': {
      post: {
        summary: "Answer what Tess asked of the caller's chats",
        description:
          'The app streaming a turn answers its `chatAsk` event: how it ' +
          'went and, for a list or a read, the answer sealed to the ' +
          "event's key (HPKE), which only the turn that asked can open. The " +
          'server keeps the sealed box for as long as that turn takes to ' +
          'collect it. An ask that is unknown, for somebody else, more ' +
          'than 30 seconds old or already answered is 404.',
        security: [{ bearer: [] }],
        parameters: [
          {
            name: 'askId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' }
          }
        ],
        requestBody: {
          required: true,
          content: json({
            type: 'object',
            required: ['outcome'],
            properties: {
              outcome: {
                type: 'string',
                enum: [
                  'done',
                  'unknown',
                  'noIdentity',
                  'opening',
                  'locked',
                  'tooYoung',
                  'notFound',
                  'noMessage',
                  'notTheirs',
                  'readOnly',
                  'refused',
                  'failed'
                ],
                description:
                  'unknown: a message was posted and its answer lost. After any other but done, nothing was read or sent'
              },
              box: {
                type: 'string',
                contentEncoding: 'base64url',
                description: 'The sealed answer, up to 256 KiB'
              }
            }
          })
        },
        responses: {
          204: { description: 'Taken' },
          400: errorResponse,
          404: errorResponse,
          ...refusals
        }
      }
    },
    '/me/tess/stop': {
      post: {
        summary: "Stop Tess's turn",
        description:
          'Stops the turn sent with `clientId` (a message, or a confirm): ' +
          'at once while it runs, or as it begins when it has not yet. A ' +
          'call to the model is given up, a tool already running finishes ' +
          'and is kept, and her reply ends with what was stored, marked ' +
          '`stopped`; the turn ends as one she answered, and its message is ' +
          'kept. Answers 204 whether or not that turn is running: a stop ' +
          'naming a turn that has ended changes nothing.',
        security: [{ bearer: [] }],
        requestBody: {
          required: true,
          content: json({
            type: 'object',
            required: ['clientId'],
            properties: {
              clientId: {
                type: 'string',
                pattern: '^[A-Za-z0-9_-]{1,64}$',
                description: 'The clientId the turn was sent with'
              }
            }
          })
        },
        responses: {
          204: { description: 'Noted' },
          400: errorResponse,
          ...refusals
        }
      }
    },
    '/me/tess/usage': {
      get: {
        summary: "The caller's tokens with Tess, by UTC week",
        description:
          'Weeks start on Monday 00:00 UTC, newest first, up to 12. Input ' +
          'counts fresh, cache-write and cache-read tokens; output is apart. ' +
          'Tracked only: there is no cap.',
        security: [{ bearer: [] }],
        responses: {
          200: {
            description: 'The weeks',
            content: json({
              type: 'object',
              required: ['weeks'],
              properties: {
                weeks: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: [
                      'weekStart',
                      'inputTokens',
                      'outputTokens',
                      'cacheReadTokens',
                      'cacheWriteTokens',
                      'requests'
                    ],
                    properties: {
                      weekStart: { type: 'string', format: 'date' },
                      inputTokens: { type: 'integer' },
                      outputTokens: { type: 'integer' },
                      cacheReadTokens: {
                        type: 'integer',
                        description:
                          'Of the input, read from the cache: its share is the hit rate'
                      },
                      cacheWriteTokens: {
                        type: 'integer',
                        description: 'Of the input, written to the cache'
                      },
                      requests: { type: 'integer' }
                    }
                  }
                }
              }
            })
          },
          ...refusals
        }
      }
    }
  }
}
