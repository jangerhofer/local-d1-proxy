import { describe, expect, it } from "bun:test"

import { default_service_label, render_launch_agent_plist } from "../src/service"

describe("macOS service helpers", () => {
  it("derives stable launchd labels from project directories", () => {
    const first_label = default_service_label("/Users/example/projects/My App")
    const second_label = default_service_label("/tmp/another/My App")

    expect(first_label).toMatch(/^dev\.local-d1-proxy\.my-app\.[0-9a-f]{8}$/)
    expect(second_label).toMatch(/^dev\.local-d1-proxy\.my-app\.[0-9a-f]{8}$/)
    expect(first_label).not.toBe(second_label)
    expect(default_service_label("/")).toMatch(/^dev\.local-d1-proxy\.project\.[0-9a-f]{8}$/)
  })

  it("renders a launchd plist for the proxy command", () => {
    const plist = render_launch_agent_plist({
      binding_name: "DB",
      config_path: "/tmp/project/wrangler.jsonc",
      host: "127.0.0.1",
      label: "dev.local-d1-proxy.project",
      persist_to: "/tmp/project/.wrangler/state/v3",
      port: 8789,
      project_dir: "/tmp/project"
    })

    expect(plist).toContain("<key>Label</key>")
    expect(plist).toContain("<string>dev.local-d1-proxy.project</string>")
    expect(plist).toContain("<key>RunAtLoad</key>")
    expect(plist).toContain("<key>KeepAlive</key>")
    expect(plist).toContain("<string>serve</string>")
    expect(plist).toContain("<string>--config</string>")
    expect(plist).toContain("<string>/tmp/project/wrangler.jsonc</string>")
    expect(plist).toContain("<string>--persist-to</string>")
    expect(plist).toContain("<string>/tmp/project/.wrangler/state/v3</string>")
    expect(plist).toContain("<string>--binding</string>")
    expect(plist).toContain("<string>DB</string>")
    expect(plist).toContain("<key>WorkingDirectory</key>")
    expect(plist).toContain("<string>/tmp/project</string>")
  })

  it("escapes XML values in generated plist content", () => {
    const plist = render_launch_agent_plist({
      binding_name: "DB",
      config_path: "/tmp/a&b/wrangler.jsonc",
      host: "127.0.0.1",
      label: "dev.local-d1-proxy.a-b",
      persist_to: "/tmp/a&b/.wrangler/state/v3",
      port: 8789,
      project_dir: "/tmp/a&b"
    })

    expect(plist).toContain("/tmp/a&amp;b/wrangler.jsonc")
    expect(plist).toContain("/tmp/a&amp;b/.wrangler/state/v3")
    expect(plist).toContain("/tmp/a&amp;b")
  })
})
