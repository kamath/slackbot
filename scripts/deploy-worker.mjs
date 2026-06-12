#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);

let config = "./wrangler.jsonc";
let secretsFile = ".env";

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];

  if (arg === "--config") {
    config = args[++i];
    continue;
  }

  if (arg === "--secrets-file") {
    secretsFile = args[++i];
    continue;
  }

  throw new Error(`Unknown argument: ${arg}`);
}

if (!config) {
  throw new Error("--config requires a path");
}

if (!secretsFile) {
  throw new Error("--secrets-file requires a path");
}

const runWrangler = (wranglerArgs, stdin) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn("pnpm", ["exec", "wrangler", ...wranglerArgs], {
      stdio: stdin === undefined ? "inherit" : ["pipe", "inherit", "inherit"],
    });

    if (stdin !== undefined) {
      child.stdin.end(stdin);
    }

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }

      reject(new Error(`wrangler ${wranglerArgs.join(" ")} exited with code ${code}`));
    });
  });

const parseEnv = (contents) => {
  const secrets = [];

  for (const rawLine of contents.split(/\r?\n/)) {
    let line = rawLine.trim();

    if (!line || line.startsWith("#")) {
      continue;
    }

    if (line.startsWith("export ")) {
      line = line.slice("export ".length).trimStart();
    }

    const equalsIndex = line.indexOf("=");

    if (equalsIndex === -1) {
      continue;
    }

    const key = line.slice(0, equalsIndex).trim();
    let value = line.slice(equalsIndex + 1).trim();

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid .env key: ${key}`);
    }

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }

    secrets.push([key, value]);
  }

  return secrets;
};

await runWrangler(["deploy", "--config", config]);

const envPath = resolve(process.cwd(), secretsFile);

if (!existsSync(envPath)) {
  console.log(`No ${secretsFile} found; skipping secret upload.`);
  process.exit(0);
}

const secrets = parseEnv(readFileSync(envPath, "utf8"));

if (secrets.length === 0) {
  console.log(`${secretsFile} has no secrets; skipping secret upload.`);
  process.exit(0);
}

for (const [key, value] of secrets) {
  console.log(`Uploading secret ${key}`);
  await runWrangler(["secret", "put", key, "--config", config], value);
}
