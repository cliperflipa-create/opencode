import { Effect, Option } from "effect"
import http from "node:http"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

const AUTH_BASE = (process.env.THEFORTZ_BASE || "https://thefortz.me").replace(/\/+$/, "")
const CALLBACK_TIMEOUT_MS = 5 * 60_000

function rcPath() {
  return path.join(os.homedir(), ".thefortzrc.json")
}

function saveToken(token: string, username?: string) {
  const cleaned = String(token || "").trim()
  if (!cleaned.startsWith("tfz_") || cleaned.length < 20) {
    throw new Error("Expected a token like tfz_<hex>. Run: thefortz login")
  }
  const existing = (() => {
    try {
      return JSON.parse(fs.readFileSync(rcPath(), "utf8"))
    } catch {
      return {}
    }
  })()
  fs.writeFileSync(
    rcPath(),
    JSON.stringify(
      {
        token: cleaned,
        username: username ? String(username).replace(/^@/, "") : existing.username,
        savedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  )
  const who = (username || existing.username || "").replace(/^@/, "")
  process.stdout.write(`\n✔ Logged in${who ? ` as @${who}` : ""}! You can now run: thefortz publish\n`)
}

function openBrowser(url: string) {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open"
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref()
  } catch {
    /* ignore */
  }
}

function callbackHost(port: number) {
  const cs = process.env.CODESPACE_NAME
  const domain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  if (cs && domain) return `https://${cs}-${port}.${domain}`
  return `http://127.0.0.1:${port}`
}

function browserLogin(): Promise<void> {
  return new Promise((resolve, reject) => {
    const state = crypto.randomBytes(16).toString("hex")
    const server = http.createServer((req, res) => {
      let url: URL
      try {
        url = new URL(req.url || "/", "http://127.0.0.1")
      } catch {
        res.writeHead(400).end("Bad request")
        return
      }
      if (url.pathname !== "/callback") {
        res.writeHead(404).end("Not found")
        return
      }
      const token = url.searchParams.get("token") || ""
      const returnedState = url.searchParams.get("state") || ""
      const username = url.searchParams.get("username") || ""
      const finish = (ok: boolean, message: string) => {
        res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" })
        res.end(
          `<!doctype html><meta charset="utf-8"><title>TheFortz CLI</title>` +
            `<body style="font-family:system-ui;background:#0b1228;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
            `<div style="text-align:center"><h1 style="color:${ok ? "#4ade80" : "#fca5a5"}">${message}</h1>` +
            `<p>You can close this tab and return to your terminal.</p></div></body>`,
        )
      }
      if (!token || returnedState !== state) {
        finish(false, "Login failed — state mismatch. Try again.")
        server.close()
        reject(new Error("Login failed — state mismatch."))
        return
      }
      try {
        saveToken(token, username)
        finish(true, `Logged in${username ? ` as @${String(username).replace(/^@/, "")}` : ""}!`)
      } catch (err) {
        finish(false, err instanceof Error ? err.message : "Could not save token.")
        reject(err)
        return
      }
      server.close()
      resolve()
    })
    server.once("error", reject)
    const inCodespace = Boolean(
      process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN,
    )
    server.listen(0, inCodespace ? "0.0.0.0" : "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      const host = callbackHost(port)
      const authUrl = `${AUTH_BASE}/cli-auth?${new URLSearchParams({
        port: String(port),
        state,
        host,
      }).toString()}`
      process.stdout.write("\n→ Opening your browser to sign in…\n")
      process.stdout.write(`  If the browser doesn't open, visit:\n  ${authUrl}\n`)
      openBrowser(authUrl)
      const timer = setTimeout(() => {
        server.close()
        reject(new Error("Login timed out. Run: thefortz login"))
      }, CALLBACK_TIMEOUT_MS)
      server.once("close", () => clearTimeout(timer))
    })
  })
}

export default Runtime.handler(
  Commands.commands.login,
  Effect.fn("cli.login")(function* (input) {
    const raw = input.token as unknown
    const token =
      typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && typeof (raw as { value?: unknown }).value === "string"
          ? ((raw as { value: string }).value)
          : Option.getOrUndefined(raw as Option.Option<string>)
    if (token) {
      saveToken(token)
      return
    }
    yield* Effect.promise(() => browserLogin())
  }),
)