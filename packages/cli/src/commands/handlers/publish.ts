import { Effect, Option } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import archiver from "archiver"
import { text, select, isCancel } from "@clack/prompts"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

const API_BASE = (process.env.THEFORTZ_BASE || "https://thefortz.me").replace(/\/+$/, "")
const FUNCTION_ID = process.env.THEFORTZ_CLI_FUNCTION_ID || "cli-deploy"
const APPWRITE_ENDPOINT = process.env.THEFORTZ_APPWRITE_ENDPOINT || "https://fra.cloud.appwrite.io/v1"
const APPWRITE_PROJECT_ID = process.env.THEFORTZ_APPWRITE_PROJECT_ID || "6a83071d00217ab38269"
const MAX_ZIP_BYTES = 25 * 1024 * 1024

const GENRES = ["Action", "Racing", "Arcade", "Puzzle", "Shooter", "Multiplayer", "Horror", "Sports"]

const DEFAULT_IGNORE = [
  "node_modules/**",
  ".git/**",
  "*.zip",
  ".thefortzrc.json",
  "dist/**",
  "build/**",
  ".next/**",
  "*.log",
]

function rcPath() {
  return path.join(os.homedir(), ".thefortzrc.json")
}

function readToken(): string {
  try {
    const rc = JSON.parse(fs.readFileSync(rcPath(), "utf8"))
    if (rc?.token) return String(rc.token)
  } catch {
    /* ignore */
  }
  throw new Error("Not logged in. Run: thefortz login")
}

function readConfig(dir: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "thefortz.json"), "utf8"))
  } catch {
    return {}
  }
}

function slugify(value: string) {
  return (
    String(value || "my-game")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "my-game"
  )
}

function titleFromFolder(dir: string) {
  return (
    path
      .basename(dir)
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim() || "My Game"
  )
}

function matchIgnore(relPosix: string, patterns: string[]) {
  const name = relPosix.split("/").pop() || relPosix
  for (const pattern of patterns) {
    const p = String(pattern || "").replace(/\\/g, "/").replace(/\/+$/, "")
    if (!p) continue
    if (!p.includes("*") && !p.includes("?") && !p.includes(".")) {
      if (relPosix === p || relPosix.startsWith(`${p}/`)) return true
      continue
    }
    if (p.endsWith("/**")) {
      const root = p.slice(0, -3)
      if (relPosix === root || relPosix.startsWith(`${root}/`)) return true
      continue
    }
    if (p.startsWith("*.") && name.endsWith(p.slice(1))) return true
    if (relPosix === p || name === p) return true
  }
  if (relPosix.startsWith("node_modules/") || relPosix === "node_modules") return true
  if (relPosix.startsWith(".git/") || relPosix === ".git") return true
  if (/\.zip$/i.test(name)) return true
  return false
}

function zipDir(dir: string, ignore: string[]): Promise<{ buffer: Buffer; fileCount: number }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let fileCount = 0
    const archive = archiver("zip", { zlib: { level: 9 } })
    archive.on("data", (chunk: Buffer) => chunks.push(chunk))
    archive.on("error", reject)
    archive.on("end", () => resolve({ buffer: Buffer.concat(chunks), fileCount }))
    const walk = (current: string) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const abs = path.join(current, entry.name)
        const rel = path.relative(dir, abs).split(path.sep).join("/")
        if (matchIgnore(rel, ignore)) continue
        if (entry.isDirectory()) walk(abs)
        else if (entry.isFile()) {
          archive.file(abs, { name: rel })
          fileCount++
        }
      }
    }
    walk(dir)
    archive.finalize()
  })
}

async function callFunction(payload: Record<string, unknown>): Promise<{ ok: boolean; data?: any; error?: string }> {
  const res = await fetch(`${APPWRITE_ENDPOINT}/functions/${encodeURIComponent(FUNCTION_ID)}/executions`, {
    method: "POST",
    headers: { "X-Appwrite-Project": APPWRITE_PROJECT_ID, "Content-Type": "application/json" },
    body: JSON.stringify({ body: JSON.stringify(payload), async: false, method: "POST" }),
  })
  const textBody = await res.text()
  let execution: any
  try {
    execution = JSON.parse(textBody)
  } catch {
    execution = null
  }
  if (!res.ok) {
    const msg = (execution && (execution.message || execution.error)) || textBody || `HTTP ${res.status}`
    return { ok: false, error: String(msg) }
  }
  if (execution?.status && execution.status !== "completed") {
    return { ok: false, error: String(execution.errors || `Function did not complete (${execution.status})`) }
  }
  const bodyStr = execution?.responseBody || ""
  if (!bodyStr) return { ok: true, data: {} }
  try {
    return { ok: true, data: JSON.parse(bodyStr) }
  } catch {
    return { ok: true, data: bodyStr }
  }
}

function resolveTarget(target?: string): { cwd: string; cleanup: () => void } {
  const abs = target ? path.resolve(process.cwd(), target) : process.cwd()
  const stat = fs.statSync(abs)
  if (stat.isDirectory()) return { cwd: abs, cleanup: () => {} }
  if (/\.html?$/i.test(abs)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thefortz-stage-"))
    fs.copyFileSync(abs, path.join(dir, "index.html"))
    return { cwd: dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
  }
  throw new Error(`Publish target must be a folder or an .html file: ${target}`)
}

async function promptWizard(defaults: { title: string; genre: string; slug: string }) {
  if (!process.stdin.isTTY) return defaults
  const title = await text({
    message: "Game name",
    placeholder: defaults.title,
    defaultValue: defaults.title,
  })
  if (isCancel(title)) return defaults
  const genre = await select({
    message: "Genre",
    options: GENRES.map((g) => ({ value: g, label: g })),
    initialValue: defaults.genre,
  })
  if (isCancel(genre)) return defaults
  return { title: String(title).trim() || defaults.title, genre: String(genre), slug: defaults.slug }
}

export default Runtime.handler(
  Commands.commands.publish,
  Effect.fn("cli.publish")(function* (input) {
    const token = yield* Effect.sync(() => readToken())
    const rootCfg = readConfig(process.cwd())
    const str = (v: unknown): string | undefined => {
      if (v == null) return undefined
      if (typeof v === "string") return v
      try {
        if (Option.isOption(v)) {
          const o = Option.getOrUndefined(v)
          return typeof o === "string" ? o : undefined
        }
      } catch {
        /* ignore */
      }
      if (typeof v === "object") {
        const anyV = v as { value?: unknown; _tag?: string }
        if (typeof anyV.value === "string") return anyV.value
      }
      return undefined
    }
    const targetArg = str(input.path)
    const targetPath = targetArg || (rootCfg.target as string) || (rootCfg.publish as string) || undefined
    const { cwd, cleanup } = resolveTarget(targetPath)
    try {
      const cfg = readConfig(cwd)
      const defaults = {
        title: String(str(input.title) || cfg.title || rootCfg.title || titleFromFolder(cwd)),
        genre: String(str(input.genre) || cfg.genre || rootCfg.genre || "Action"),
        slug: slugify(String(str(input.slug) || cfg.slug || rootCfg.slug || titleFromFolder(cwd))),
      }
      const chosen = yield* Effect.promise(() => promptWizard(defaults))

      const description = String(str(input.description) || cfg.description || rootCfg.description || "").trim()
      const thumbnailPath = str(input.thumbnail) || (cfg.thumbnail as string) || undefined
      let thumbnailBase64: string | undefined
      let thumbnailName: string | undefined
      if (thumbnailPath) {
        const abs = path.resolve(process.cwd(), thumbnailPath)
        if (fs.existsSync(abs)) {
          thumbnailBase64 = fs.readFileSync(abs).toString("base64")
          thumbnailName = path.basename(abs)
        }
      }

      const indexHtml = path.join(cwd, "index.html")
      if (!fs.existsSync(indexHtml)) throw new Error("index.html not found in the publish target.")

      process.stdout.write(`\n→ Packaging "${chosen.title}" (${chosen.slug}) …\n`)
      const { buffer, fileCount } = yield* Effect.promise(() => zipDir(cwd, DEFAULT_IGNORE))
      const mb = (buffer.byteLength / (1024 * 1024)).toFixed(2)
      process.stdout.write(`✔ Zipped ${fileCount} file(s) → ${mb} MB\n`)
      if (buffer.byteLength > MAX_ZIP_BYTES) {
        throw new Error(`Zip is ${mb} MB; the TheFortz limit is 25 MB. Publish a single game folder or .html file.`)
      }

      process.stdout.write(`→ Publishing to TheFortz (${API_BASE}) …\n`)
      const result = yield* Effect.promise(() =>
        callFunction({
          action: "push",
          token,
          title: chosen.title,
          slug: chosen.slug,
          genre: chosen.genre,
          description,
          thumbnailBase64,
          thumbnailName,
          zipBase64: buffer.toString("base64"),
        }),
      )
      if (!result.ok) throw new Error(result.error || "Publish failed.")
      const data = result.data || {}
      if (data.ok === false) throw new Error(data.error || data.message || "Publish rejected.")

      // Persist choices so future publishes update the same game.
      try {
        fs.writeFileSync(
          path.join(process.cwd(), "thefortz.json"),
          JSON.stringify({ title: chosen.title, genre: chosen.genre, slug: chosen.slug, ...rootCfg, target: targetPath || rootCfg.target }, null, 2),
        )
      } catch {
        /* ignore */
      }

      const url = data.url || data.playUrl || ""
      process.stdout.write("\n")
      process.stdout.write(`✔ ${data.message || "Published"}\n`)
      if (data.status || data.reviewStatus) process.stdout.write(`  status : ${data.reviewStatus || data.status}\n`)
      if (data.id) process.stdout.write(`  id     : ${data.id}\n`)
      if (url) process.stdout.write(`  url    : ${url}\n`)
      if (data.playUrl && data.playUrl !== url) process.stdout.write(`  play   : ${data.playUrl}\n`)
      process.stdout.write("\n")
    } finally {
      cleanup()
    }
  }),
)