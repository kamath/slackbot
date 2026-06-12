import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'

type SlackBindings = {
  PUBLIC_API_URL?: string
  SLACK_BOT_TOKEN?: string
  SLACK_CLIENT_ID?: string
  SLACK_CLIENT_SECRET?: string
  SLACK_INSTALLATIONS?: KVNamespace
  SLACK_SIGNING_SECRET: string
  SLACK_OAUTH_STATE_SECRET?: string
  SLACK_REDIRECT_URI?: string
  SLACK_SCOPES?: string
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
    team_id: z.string().optional(),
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

const slackOAuthAccessResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  access_token: z.string().optional(),
  token_type: z.string().optional(),
  scope: z.string().optional(),
  bot_user_id: z.string().optional(),
  app_id: z.string().optional(),
  team: z
    .object({
      id: z.string(),
      name: z.string().optional(),
    })
    .optional(),
  enterprise: z
    .object({
      id: z.string(),
      name: z.string().optional(),
    })
    .nullable()
    .optional(),
  authed_user: z
    .object({
      id: z.string(),
      scope: z.string().optional(),
      access_token: z.string().optional(),
      token_type: z.string().optional(),
    })
    .optional(),
})

const oauthStatePayloadSchema = z.object({
  exp: z.number(),
  nonce: z.string(),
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
const slackOAuthAuthorizeUrl = 'https://slack.com/oauth/v2/authorize'
const defaultSlackScopes = [
  'app_mentions:read',
  'channels:manage',
  'channels:read',
  'chat:write',
  'users:read',
  'users:read.email',
]
const invalidSignatureResponse = {
  ok: false,
  error: 'invalid_signature',
} as const
const invalidJsonResponse = { ok: false, error: 'invalid_json' } as const
const invalidPayloadResponse = { ok: false, error: 'invalid_payload' } as const
const okResponse = { ok: true } as const

class SlackApiError extends Error {
  readonly method: string
  readonly slackError: string

  constructor(method: string, slackError: string) {
    super(`Slack API ${method} failed: ${slackError}`)
    this.method = method
    this.slackError = slackError
  }
}

const createChannelRequestSchema = z
  .object({
    name: z.string().min(1).max(80).optional().openapi({
      example: 'sales',
      description:
        'Optional suffix. "sales" creates #hookfish-sales. Omit to create #hookfish.',
    }),
    teamId: z.string().min(1).optional().openapi({
      example: 'T0123456789',
      description:
        'Slack workspace/team ID to use for OAuth installs. Omit to use the default installed workspace or SLACK_BOT_TOKEN.',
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

const oauthInstallRoute = createRoute({
  method: 'get',
  path: '/install',
  summary: 'Start Slack OAuth installation',
  description:
    'Redirects the user to Slack OAuth v2 to install Hookfish into a workspace.',
  request: {
    query: z.object({
      team: z.string().optional().openapi({
        example: 'T0123456789',
        description: 'Optional Slack workspace ID to preselect.',
      }),
    }),
  },
  responses: {
    302: {
      description: 'Redirect to Slack OAuth',
    },
    500: {
      description: 'OAuth is not configured',
      content: {
        'application/json': {
          schema: createChannelErrorResponseSchema,
        },
      },
    },
  },
})

const oauthCallbackRoute = createRoute({
  method: 'get',
  path: '/oauth/callback',
  summary: 'Complete Slack OAuth installation',
  description:
    'Exchanges Slack OAuth v2 authorization codes for bot tokens and stores the installation.',
  request: {
    query: z.object({
      code: z.string().optional(),
      state: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: 'Slack installation result',
      content: {
        'text/html': {
          schema: z.string(),
        },
      },
    },
    400: {
      description: 'Slack installation failed',
      content: {
        'text/html': {
          schema: z.string(),
        },
      },
    },
    500: {
      description: 'OAuth is not configured or storage failed',
      content: {
        'text/html': {
          schema: z.string(),
        },
      },
    },
  },
})

export const slackRoutes = new OpenAPIHono<{
  Bindings: SlackBindings
}>()
  .openapi(oauthInstallRoute, async (c) => {
    const oauthConfig = getSlackOAuthConfig(c.env, c.req.raw)

    if (!oauthConfig) {
      return c.json({ ok: false, error: 'missing_oauth_config' }, 500)
    }

    const state = await createOAuthState(c.env)
    const scopes = c.env.SLACK_SCOPES?.trim() || defaultSlackScopes.join(',')
    const params = new URLSearchParams({
      client_id: oauthConfig.clientId,
      redirect_uri: oauthConfig.redirectUri,
      scope: scopes,
      state,
    })
    const team = c.req.valid('query').team

    if (team) {
      params.set('team', team)
    }

    return c.redirect(`${slackOAuthAuthorizeUrl}?${params.toString()}`, 302)
  })
  .openapi(oauthCallbackRoute, async (c) => {
    const query = c.req.valid('query')

    if (query.error) {
      return c.html(
        renderInstallResult('Slack installation failed', query.error),
        400,
      )
    }

    if (!query.code || !query.state) {
      return c.html(
        renderInstallResult(
          'Slack installation failed',
          'missing_code_or_state',
        ),
        400,
      )
    }

    const oauthConfig = getSlackOAuthConfig(c.env, c.req.raw)

    if (!oauthConfig) {
      return c.html(
        renderInstallResult(
          'Slack installation failed',
          'missing_oauth_config',
        ),
        500,
      )
    }

    const isValidState = await verifyOAuthState(query.state, c.env)

    if (!isValidState) {
      return c.html(
        renderInstallResult('Slack installation failed', 'invalid_state'),
        400,
      )
    }

    let installation: SlackInstallation

    try {
      installation = await exchangeOAuthCode({
        code: query.code,
        clientId: oauthConfig.clientId,
        clientSecret: oauthConfig.clientSecret,
        redirectUri: oauthConfig.redirectUri,
      })
      await saveSlackInstallation(c.env, installation)
    } catch (error) {
      return c.html(
        renderInstallResult(
          'Slack installation failed',
          getErrorMessage(error),
        ),
        500,
      )
    }

    const workspaceName = installation.teamName || installation.teamId
    return c.html(
      renderInstallResult(
        'Hookfish is installed',
        `Installed in ${workspaceName}. You can close this window.`,
      ),
      200,
    )
  })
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
      handleSlackEvent(payload.event, c.env, payload.team_id).catch(
        (error: unknown) => {
          const context = {
            eventType: payload.event.type,
            teamId: payload.team_id || 'missing',
            channel: payload.event.channel || 'missing',
          }

          if (error instanceof SlackApiError) {
            console.error('Slack event handling failed:', {
              ...context,
              method: error.method,
              slackError: error.slackError,
            })
            return
          }

          console.error('Slack event handling failed:', {
            ...context,
            error: getErrorMessage(error),
          })
        },
      ),
    )

    return c.json(okResponse, 200)
  })
  .openapi(createChannelRoute, async (c) => {
    const request = c.req.valid('json')
    const channelName = buildHookfishChannelName(request.name)

    if (!channelName) {
      return c.json({ ok: false, error: 'invalid_name' }, 400)
    }

    let result: FindOrCreateChannelResult

    try {
      const botToken = await getBotToken(c.env, request.teamId)
      result = await findOrCreateSlackChannel(channelName, botToken)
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
  teamId?: string,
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

  const botToken = await getBotToken(env, teamId)
  const user = await getSlackUser(event.user, botToken)
  const name =
    user.profile?.real_name ||
    user.real_name ||
    user.profile?.display_name ||
    user.name ||
    'Unknown user'
  const email = user.profile?.email || 'email unavailable'
  const message = event.text.trim()

  await postSlackMessage(botToken, {
    channel: event.channel,
    threadTs: event.thread_ts || event.ts,
    text: `<@${event.user}> sent this:\nName: ${name}\nEmail: ${email}\nMessage: ${message}`,
  })
}

type SlackInstallation = {
  appId?: string
  botToken: string
  botUserId?: string
  enterpriseId?: string
  enterpriseName?: string
  scope?: string
  teamId: string
  teamName?: string
  tokenType?: string
  installedAt: string
}

async function exchangeOAuthCode(options: {
  code: string
  clientId: string
  clientSecret: string
  redirectUri: string
}): Promise<SlackInstallation> {
  const body = new URLSearchParams({
    code: options.code,
    client_id: options.clientId,
    client_secret: options.clientSecret,
    redirect_uri: options.redirectUri,
  })
  const response = await fetch(`${slackApiBaseUrl}/oauth.v2.access`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })
  const data = slackOAuthAccessResponseSchema.parse(await response.json())

  if (!data.ok || !data.access_token || !data.team?.id) {
    throw new Error(data.error || 'Failed to complete Slack OAuth')
  }

  return {
    appId: data.app_id,
    botToken: data.access_token,
    botUserId: data.bot_user_id,
    enterpriseId: data.enterprise?.id,
    enterpriseName: data.enterprise?.name,
    scope: data.scope,
    teamId: data.team.id,
    teamName: data.team.name,
    tokenType: data.token_type,
    installedAt: new Date().toISOString(),
  }
}

async function getBotToken(env: SlackBindings, teamId?: string) {
  const installation = await getSlackInstallation(env, teamId)

  if (installation) {
    console.log('Using Slack OAuth installation token', {
      requestedTeamId: teamId || 'default',
      installationTeamId: installation.teamId,
      installationAppId: installation.appId || 'missing',
    })
    return installation.botToken
  }

  if (env.SLACK_INSTALLATIONS) {
    throw new Error('missing_slack_installation')
  }

  throw new Error('missing_installation_store')
}

async function getSlackInstallation(env: SlackBindings, teamId?: string) {
  if (!env.SLACK_INSTALLATIONS) {
    console.error('Slack installation lookup skipped: missing KV binding')
    return undefined
  }

  const key = teamId
    ? slackInstallationKey(teamId)
    : 'slack:installation:default'
  const installation = await env.SLACK_INSTALLATIONS.get<SlackInstallation>(
    key,
    'json',
  )

  if (installation || !teamId) {
    console.log('Slack installation lookup result', {
      requestedTeamId: teamId || 'default',
      key,
      found: Boolean(installation),
    })
    return installation || undefined
  }

  const defaultInstallation =
    await env.SLACK_INSTALLATIONS.get<SlackInstallation>(
      'slack:installation:default',
      'json',
    )

  console.log('Slack installation lookup result', {
    requestedTeamId: teamId,
    key,
    found: false,
    defaultKey: 'slack:installation:default',
    defaultFound: Boolean(defaultInstallation),
  })

  return defaultInstallation || undefined
}

async function saveSlackInstallation(
  env: SlackBindings,
  installation: SlackInstallation,
) {
  if (!env.SLACK_INSTALLATIONS) {
    throw new Error('missing_installation_store')
  }

  await Promise.all([
    env.SLACK_INSTALLATIONS.put(
      slackInstallationKey(installation.teamId),
      JSON.stringify(installation),
    ),
    env.SLACK_INSTALLATIONS.put(
      'slack:installation:default',
      JSON.stringify(installation),
    ),
  ])
}

function slackInstallationKey(teamId: string) {
  return `slack:installation:${teamId}`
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
    throw new SlackApiError('users.info', data.error || 'missing_user')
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
    throw new SlackApiError(
      'conversations.create',
      data.error || 'missing_channel',
    )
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
    if (
      !(error instanceof SlackApiError) ||
      error.slackError !== 'name_taken'
    ) {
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
      throw new SlackApiError(
        'conversations.list',
        data.error || 'missing_channels',
      )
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
    throw new SlackApiError('chat.postMessage', data.error || 'unknown_error')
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

function getSlackOAuthConfig(env: SlackBindings, request: Request) {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
    return undefined
  }

  return {
    clientId: env.SLACK_CLIENT_ID,
    clientSecret: env.SLACK_CLIENT_SECRET,
    redirectUri: getSlackRedirectUri(env, request),
  }
}

function getSlackRedirectUri(env: SlackBindings, request: Request) {
  if (env.SLACK_REDIRECT_URI) {
    return env.SLACK_REDIRECT_URI
  }

  if (env.PUBLIC_API_URL) {
    return `${env.PUBLIC_API_URL.replace(/\/+$/g, '')}/slack/oauth/callback`
  }

  return new URL('/api/slack/oauth/callback', request.url).toString()
}

async function createOAuthState(env: SlackBindings) {
  const payload = {
    exp: Math.floor(Date.now() / 1000) + 60 * 10,
    nonce: crypto.randomUUID(),
  }
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const signature = await signOAuthState(encodedPayload, env)

  return `${encodedPayload}.${signature}`
}

async function verifyOAuthState(state: string, env: SlackBindings) {
  const [encodedPayload, signature] = state.split('.')

  if (!encodedPayload || !signature) {
    return false
  }

  const expectedSignature = await signOAuthState(encodedPayload, env)

  if (!timingSafeEqual(expectedSignature, signature)) {
    return false
  }

  try {
    const payload = oauthStatePayloadSchema.parse(
      JSON.parse(base64UrlDecode(encodedPayload)),
    )

    return payload.exp >= Date.now() / 1000
  } catch {
    return false
  }
}

async function signOAuthState(payload: string, env: SlackBindings) {
  const secret = env.SLACK_OAUTH_STATE_SECRET || env.SLACK_SIGNING_SECRET
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(payload))

  return base64UrlEncode(digest)
}

function base64UrlEncode(value: string | ArrayBuffer) {
  const bytes =
    typeof value === 'string'
      ? new TextEncoder().encode(value)
      : new Uint8Array(value)
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll(/=+$/g, '')
}

function base64UrlDecode(value: string) {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    '=',
  )
  const binary = atob(padded)
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))

  return new TextDecoder().decode(bytes)
}

function renderInstallResult(title: string, message: string) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>
      body {
        align-items: center;
        background: #f8f8f8;
        color: #1d1c1d;
        display: flex;
        font-family: Arial, sans-serif;
        justify-content: center;
        margin: 0;
        min-height: 100vh;
      }
      main {
        max-width: 36rem;
        padding: 2rem;
      }
      h1 {
        font-size: 1.75rem;
        margin: 0 0 0.75rem;
      }
      p {
        line-height: 1.5;
        margin: 0;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
    </main>
  </body>
</html>`
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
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
