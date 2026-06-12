#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2)

let config = './wrangler.jsonc'
let secretsFile = '.env'
let dryRun = false

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]

  if (arg === '--config') {
    config = args[++i]
    continue
  }

  if (arg === '--secrets-file') {
    secretsFile = args[++i]
    continue
  }

  if (arg === '--dry-run') {
    dryRun = true
    continue
  }

  throw new Error(`Unknown argument: ${arg}`)
}

if (!config) {
  throw new Error('--config requires a path')
}

if (!secretsFile) {
  throw new Error('--secrets-file requires a path')
}

const runWrangler = (wranglerArgs, stdin) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn('pnpm', ['exec', 'wrangler', ...wranglerArgs], {
      stdio: stdin === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
    })

    if (stdin !== undefined) {
      child.stdin.end(stdin)
    }

    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise()
        return
      }

      reject(
        new Error(
          `wrangler ${wranglerArgs.join(' ')} exited with code ${code}`,
        ),
      )
    })
  })

const parseEnv = (contents) => {
  const secrets = []

  for (const rawLine of contents.split(/\r?\n/)) {
    let line = rawLine.trim()

    if (!line || line.startsWith('#')) {
      continue
    }

    if (line.startsWith('export ')) {
      line = line.slice('export '.length).trimStart()
    }

    const equalsIndex = line.indexOf('=')

    if (equalsIndex === -1) {
      continue
    }

    const key = line.slice(0, equalsIndex).trim()
    let value = line.slice(equalsIndex + 1).trim()

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid .env key: ${key}`)
    }

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '')
    }

    secrets.push([key, value])
  }

  return secrets
}

const envPath = resolve(process.cwd(), secretsFile)

if (!existsSync(envPath)) {
  console.log(`No ${secretsFile} found; skipping secret upload.`)
  await runWrangler([
    'deploy',
    '--config',
    config,
    ...(dryRun ? ['--dry-run'] : []),
  ])
  process.exit(0)
}

const secrets = parseEnv(readFileSync(envPath, 'utf8'))

if (secrets.length === 0) {
  console.log(`${secretsFile} has no secrets; skipping secret upload.`)
  await runWrangler([
    'deploy',
    '--config',
    config,
    ...(dryRun ? ['--dry-run'] : []),
  ])
  process.exit(0)
}

const validateWorkosEnv = (entries) => {
  const env = Object.fromEntries(entries)
  const requiredKeys = [
    'WORKOS_API_KEY',
    'WORKOS_CLIENT_ID',
    'WORKOS_COOKIE_PASSWORD',
    'WORKOS_APP_URL',
    'WORKOS_REDIRECT_URI',
    'VITE_WORKOS_APP_URL',
  ]
  const hasWorkosEnv = requiredKeys.some((key) => key in env)

  if (!hasWorkosEnv) {
    return
  }

  for (const key of requiredKeys) {
    if (!env[key]) {
      throw new Error(`${secretsFile} is missing required ${key}`)
    }
  }

  const appUrl = env.WORKOS_APP_URL.replace(/\/$/, '')
  const publicAppUrl = env.VITE_WORKOS_APP_URL.replace(/\/$/, '')
  const redirectUri = env.WORKOS_REDIRECT_URI.replace(/\/$/, '')
  const expectedRedirectUri = `${appUrl}/api/auth/callback`

  if (publicAppUrl !== appUrl) {
    throw new Error(
      `${secretsFile} must set VITE_WORKOS_APP_URL to the same origin as WORKOS_APP_URL`,
    )
  }

  if (redirectUri !== expectedRedirectUri) {
    throw new Error(
      `${secretsFile} must set WORKOS_REDIRECT_URI to ${expectedRedirectUri}`,
    )
  }

  if (secretsFile.includes('production')) {
    const url = new URL(appUrl)

    if (url.protocol !== 'https:') {
      throw new Error(`${secretsFile} WORKOS_APP_URL must use https`)
    }
  }
}

validateWorkosEnv(secrets)

await runWrangler([
  'deploy',
  '--config',
  config,
  '--secrets-file',
  envPath,
  ...(dryRun ? ['--dry-run'] : []),
])
