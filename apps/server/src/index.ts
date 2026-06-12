import { swaggerUI } from '@hono/swagger-ui'
import { OpenAPIHono } from '@hono/zod-openapi'
import { cors } from 'hono/cors'

import { slackRoutes } from './routes/slack'
import { statsRoutes } from './routes/stats'

type Bindings = {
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

const api = new OpenAPIHono<{ Bindings: Bindings }>()
  .doc('/openapi.json', (c) => ({
    openapi: '3.1.0',
    info: {
      title: 'Template API',
      version: '0.0.0',
    },
    servers: [{ url: c.env.PUBLIC_API_URL || '/api' }],
  }))
  .get('/', swaggerUI({ url: '/api/openapi.json' }))
  .use('/stats', cors())
  .route('/stats', statsRoutes)
  .route('/slack', slackRoutes)

const app = new OpenAPIHono().route('/api', api)

export type AppType = typeof api

export default app
