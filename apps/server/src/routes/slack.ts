import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'

type SlackBindings = {
  SLACK_BOT_TOKEN: string
  SLACK_SIGNING_SECRET: string
}

const slackAppMentionEventSchema = z.object({
  type: z.string(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  text: z.string().optional(),
  channel: z.string().optional(),
  ts: z.string().optional(),
  thread_ts: z.string().optional(),
})

const slackEventEnvelopeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('url_verification'),
    challenge: z.string(),
  }),
  z.object({
    type: z.literal('event_callback'),
    event: slackAppMentionEventSchema,
  }),
])

const slackUserInfoResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  user: z
    .object({
      name: z.string().optional(),
      real_name: z.string().optional(),
      profile: z
        .object({
          display_name: z.string().optional(),
          real_name: z.string().optional(),
          email: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
})

const slackApiResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
})

const slackCreateChannelResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  channel: z
    .object({
      id: z.string(),
      name: z.string(),
      is_member: z.boolean().optional(),
    })
    .optional(),
})

const slackListChannelsResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  channels: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        is_member: z.boolean().optional(),
        is_archived: z.boolean().optional(),
      }),
    )
    .optional(),
  response_metadata: z
    .object({
      next_cursor: z.string().optional(),
    })
    .optional(),
})

type SlackAppMentionEvent = z.infer<typeof slackAppMentionEventSchema>
type SlackChannel = NonNullable<
  z.infer<typeof slackCreateChannelResponseSchema>['channel']
>
type ListedSlackChannel = NonNullable<
  z.infer<typeof slackListChannelsResponseSchema>['channels']
>[number]

const slackApiBaseUrl = 'https://slack.com/api'
const invalidSignatureResponse = {
  ok: false,
  error: 'invalid_signature',
} as const
const invalidJsonResponse = { ok: false, error: 'invalid_json' } as const
const invalidPayloadResponse = { ok: false, error: 'invalid_payload' } as const
const okResponse = { ok: true } as const

const createChannelRequestSchema = z
  .object({
    name: z.string().min(1).max(80).optional().openapi({
      example: 'sales',
      description:
        'Optional suffix. "sales" creates #hookfish-sales. Omit to create #hookfish.',
    }),
  })
  .openapi('CreateHookfishChannelRequest')

const createChannelSuccessResponseSchema = z
  .object({
    ok: z.literal(true),
    channel: z.object({
      id: z.string().openapi({ example: 'C0123456789' }),
      name: z.string().openapi({ example: 'hookfish-sales' }),
      displayName: z.string().openapi({ example: '#hookfish-sales' }),
      botIsMember: z.boolean().openapi({ example: true }),
      created: z.boolean().openapi({
        example: false,
        description:
          'true when Slack created a new channel, false when the existing channel was reused.',
      }),
    }),
  })
  .openapi('CreateHookfishChannelSuccessResponse')

const createChannelErrorResponseSchema = z
  .object({
    ok: z.literal(false),
    error: z.string().openapi({ example: 'name_taken' }),
  })
  .openapi('CreateHookfishChannelErrorResponse')

const slackEventsRoute = createRoute({
  method: 'post',
  path: '/events',
  summary: 'Handle Slack Events API callbacks',
  description:
    'Verifies Slack request signatures, responds to URL verification challenges, and replies to app mentions with the sender email, name, and message contents.',
  request: {
    headers: z.object({
      'x-slack-signature': z.string().openapi({
        example:
          'v0=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
      'x-slack-request-timestamp': z.string().openapi({
        example: '1718160000',
      }),
    }),
    body: {
      content: {
        'application/json': {
          schema: slackEventEnvelopeSchema.openapi('SlackEventEnvelope'),
        },
      },
      required: true,
    },
  },
  responses: {
    200: {
      description:
        'Slack callback accepted or URL verification challenge returned',
      content: {
        'application/json': {
          schema: z
            .union([
              z.object({ ok: z.literal(true) }),
              z.object({ challenge: z.string() }),
            ])
            .openapi('SlackEventsSuccessResponse'),
        },
      },
    },
    400: {
      description: 'Invalid JSON or unsupported Slack payload',
      content: {
        'application/json': {
          schema: z
            .object({
              ok: z.literal(false),
              error: z.enum(['invalid_json', 'invalid_payload']),
            })
            .openapi('SlackEventsBadRequestResponse'),
        },
      },
    },
    401: {
      description: 'Slack request signature verification failed',
      content: {
        'application/json': {
          schema: z
            .object({
              ok: z.literal(false),
              error: z.literal('invalid_signature'),
            })
            .openapi('SlackEventsUnauthorizedResponse'),
        },
      },
    },
  },
})

const createChannelRoute = createRoute({
  method: 'post',
  path: '/channels',
  summary: 'Create a Hookfish Slack channel',
  description:
    'Idempotently creates #hookfish by default, or #hookfish-{name} when a name is provided. If the channel already exists, it is returned as a successful reused channel.',
  request: {
    body: {
      content: {
        'application/json': {
          schema: createChannelRequestSchema,
        },
      },
      required: false,
    },
  },
  responses: {
    200: {
      description: 'Channel created',
      content: {
        'application/json': {
          schema: createChannelSuccessResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid requested channel name',
      content: {
        'application/json': {
          schema: createChannelErrorResponseSchema,
        },
      },
    },
    502: {
      description: 'Slack API rejected the channel creation request',
      content: {
        'application/json': {
          schema: createChannelErrorResponseSchema,
        },
      },
    },
  },
})

export const slackRoutes = new OpenAPIHono<{
  Bindings: SlackBindings
}>()
  .openapi(slackEventsRoute, async (c) => {
    const body = await c.req.text()
    const isVerified = await verifySlackRequest({
      body,
      signingSecret: c.env.SLACK_SIGNING_SECRET,
      signature: c.req.header('x-slack-signature'),
      timestamp: c.req.header('x-slack-request-timestamp'),
    })

    if (!isVerified) {
      return c.json(invalidSignatureResponse, 401)
    }

    let rawPayload: unknown

    try {
      rawPayload = JSON.parse(body)
    } catch {
      return c.json(invalidJsonResponse, 400)
    }

    const payloadResult = slackEventEnvelopeSchema.safeParse(rawPayload)

    if (!payloadResult.success) {
      return c.json(invalidPayloadResponse, 400)
    }

    const payload = payloadResult.data

    if (payload.type === 'url_verification') {
      return c.json({ challenge: payload.challenge }, 200)
    }

    if (payload.type !== 'event_callback') {
      return c.json(okResponse, 200)
    }

    c.executionCtx.waitUntil(
      handleSlackEvent(payload.event, c.env).catch((error: unknown) => {
        console.error('Slack event handling failed:', getErrorMessage(error))
      }),
    )

    return c.json(okResponse, 200)
  })
  .openapi(createChannelRoute, async (c) => {
    if (!c.env.SLACK_BOT_TOKEN) {
      return c.json({ ok: false, error: 'missing_bot_token' }, 502)
    }

    const request = c.req.valid('json')
    const channelName = buildHookfishChannelName(request.name)

    if (!channelName) {
      return c.json({ ok: false, error: 'invalid_name' }, 400)
    }

    let result: FindOrCreateChannelResult

    try {
      result = await findOrCreateSlackChannel(
        channelName,
        c.env.SLACK_BOT_TOKEN,
      )
    } catch (error) {
      return c.json({ ok: false, error: getErrorMessage(error) }, 502)
    }

    return c.json(
      {
        ok: true,
        channel: {
          id: result.channel.id,
          name: result.channel.name,
          displayName: `#${result.channel.name}`,
          botIsMember: result.channel.is_member ?? true,
          created: result.created,
        },
      },
      200,
    )
  })

async function handleSlackEvent(
  event: SlackAppMentionEvent,
  env: SlackBindings,
) {
  if (
    event.type !== 'app_mention' ||
    event.bot_id ||
    !event.user ||
    !event.channel ||
    !event.text
  ) {
    return
  }

  if (!env.SLACK_BOT_TOKEN) {
    throw new Error('Missing SLACK_BOT_TOKEN')
  }

  const user = await getSlackUser(event.user, env.SLACK_BOT_TOKEN)
  const name =
    user.profile?.real_name ||
    user.real_name ||
    user.profile?.display_name ||
    user.name ||
    'Unknown user'
  const email = user.profile?.email || 'email unavailable'
  const message = event.text.trim()

  await postSlackMessage(env.SLACK_BOT_TOKEN, {
    channel: event.channel,
    threadTs: event.thread_ts || event.ts,
    text: `<@${event.user}> sent this:\nName: ${name}\nEmail: ${email}\nMessage: ${message}`,
  })
}

async function getSlackUser(userId: string, botToken: string) {
  const response = await fetch(
    `${slackApiBaseUrl}/users.info?user=${encodeURIComponent(userId)}`,
    {
      headers: {
        Authorization: `Bearer ${botToken}`,
      },
    },
  )
  const data = slackUserInfoResponseSchema.parse(await response.json())

  if (!data.ok || !data.user) {
    throw new Error(data.error || 'Failed to read Slack user')
  }

  return data.user
}

async function createSlackChannel(channelName: string, botToken: string) {
  const response = await fetch(`${slackApiBaseUrl}/conversations.create`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${botToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      name: channelName,
      is_private: false,
    }),
  })
  const data = slackCreateChannelResponseSchema.parse(await response.json())

  if (!data.ok || !data.channel) {
    throw new Error(data.error || 'Failed to create Slack channel')
  }

  return data.channel
}

type FindOrCreateChannelResult = {
  channel: SlackChannel | ListedSlackChannel
  created: boolean
}

async function findOrCreateSlackChannel(
  channelName: string,
  botToken: string,
): Promise<FindOrCreateChannelResult> {
  const existingChannel = await findSlackChannel(channelName, botToken)

  if (existingChannel) {
    return { channel: existingChannel, created: false }
  }

  try {
    const channel = await createSlackChannel(channelName, botToken)
    return { channel, created: true }
  } catch (error) {
    if (getErrorMessage(error) !== 'name_taken') {
      throw error
    }

    const channel = await findSlackChannel(channelName, botToken)

    if (!channel) {
      throw error
    }

    return { channel, created: false }
  }
}

async function findSlackChannel(channelName: string, botToken: string) {
  let cursor = ''

  do {
    const searchParams = new URLSearchParams({
      exclude_archived: 'true',
      limit: '200',
      types: 'public_channel',
    })

    if (cursor) {
      searchParams.set('cursor', cursor)
    }

    const response = await fetch(
      `${slackApiBaseUrl}/conversations.list?${searchParams.toString()}`,
      {
        headers: {
          Authorization: `Bearer ${botToken}`,
        },
      },
    )
    const data = slackListChannelsResponseSchema.parse(await response.json())

    if (!data.ok || !data.channels) {
      throw new Error(data.error || 'Failed to list Slack channels')
    }

    const channel = data.channels.find(
      (candidate) => candidate.name === channelName && !candidate.is_archived,
    )

    if (channel) {
      return channel
    }

    cursor = data.response_metadata?.next_cursor || ''
  } while (cursor)

  return undefined
}

async function postSlackMessage(
  botToken: string,
  message: { channel: string; threadTs?: string; text: string },
) {
  const response = await fetch(`${slackApiBaseUrl}/chat.postMessage`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${botToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      channel: message.channel,
      text: message.text,
      thread_ts: message.threadTs,
    }),
  })
  const data = slackApiResponseSchema.parse(await response.json())

  if (!data.ok) {
    throw new Error(data.error || 'Failed to post Slack message')
  }
}

async function verifySlackRequest(options: {
  body: string
  signingSecret: string
  signature?: string
  timestamp?: string
}) {
  if (!options.signature || !options.timestamp) {
    return false
  }

  const timestampSeconds = Number(options.timestamp)

  if (
    !Number.isFinite(timestampSeconds) ||
    Math.abs(Date.now() / 1000 - timestampSeconds) > 60 * 5
  ) {
    return false
  }

  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(options.signingSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signatureBase = `v0:${options.timestamp}:${options.body}`
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(signatureBase),
  )
  const expectedSignature = `v0=${arrayBufferToHex(digest)}`

  return timingSafeEqual(expectedSignature, options.signature)
}

function arrayBufferToHex(buffer: ArrayBuffer) {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function timingSafeEqual(left: string, right: string) {
  const encoder = new TextEncoder()
  const leftBytes = encoder.encode(left)
  const rightBytes = encoder.encode(right)
  let diff = leftBytes.length ^ rightBytes.length
  const length = Math.max(leftBytes.length, rightBytes.length)

  for (let index = 0; index < length; index += 1) {
    diff |= (leftBytes[index] || 0) ^ (rightBytes[index] || 0)
  }

  return diff === 0
}

function buildHookfishChannelName(name?: string) {
  if (!name) {
    return 'hookfish'
  }

  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/^hookfish[-_]?/, '')
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')

  if (!normalized) {
    return ''
  }

  return `hookfish-${normalized}`.slice(0, 80).replaceAll(/[-_]+$/g, '')
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}
