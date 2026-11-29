import { RGBA } from "@opentui/core"
import { openUrl } from "@opencode/util/open"
import { useToast } from "../ui/toast"
import { useClipboard } from "../context/clipboard"

const PURPLE = RGBA.fromHex("#a855f7")

function studioBase(): string {
  if (process.env.THEFORTZ_STUDIO_URL) return process.env.THEFORTZ_STUDIO_URL.replace(/\/$/, "")
  const name = process.env.CODESPACE_NAME
  const domain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  if (name && domain) return `https://${name}-3000.${domain}`
  return "https://bolt-di.pages.dev"
}

export function PublishButton() {
  const toast = useToast()
  const clipboard = useClipboard()

  const open = () => {
    const url = `${studioBase()}/?publish=1`
    void openUrl(url).catch(() => {})
    void clipboard.write(url).catch(() => {})
    toast.show({ variant: "info", title: "Studio publish form", message: url, duration: 8000 })
  }

  return (
    <box position="absolute" top={0} right={2} zIndex={2000}>
      <box
        border
        borderColor={PURPLE}
        paddingLeft={2}
        paddingRight={2}
        onClick={open}
      >
        <text fg={PURPLE}>⬆ Publish</text>
      </box>
    </box>
  )
}