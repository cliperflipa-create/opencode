import { RGBA } from "@opentui/core"
import { openUrl } from "@opencode/util/open"
import { useToast } from "../ui/toast"
import { useClipboard } from "../context/clipboard"

const PURPLE = RGBA.fromHex("#a855f7")

export function studioBase(): string {
  if (process.env.THEFORTZ_STUDIO_URL) return process.env.THEFORTZ_STUDIO_URL.replace(/\/$/, "")
  const name = process.env.CODESPACE_NAME
  const domain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  if (name && domain) return `https://${name}-3000.${domain}`
  return "https://bolt-di.pages.dev"
}

export function usePublish() {
  const toast = useToast()
  const clipboard = useClipboard()

  return () => {
    const url = `${studioBase()}/?publish=1`
    void openUrl(url).catch(() => {})
    void clipboard.write(url).catch(() => {})
    toast.show({
      variant: "info",
      title: "Studio publish form",
      message: `${url}  (start the Game Studio on port 3000 first)`,
      duration: 10000,
    })
  }
}

export function PublishHint() {
  const open = usePublish()
  return (
    <box onMouseUp={open} paddingLeft={1} paddingRight={1}>
      <text fg={PURPLE}>/publish</text>
      <text fg={PURPLE}> to publish game</text>
    </box>
  )
}