import { describe, expect, it } from "bun:test"

import type { D1DatabaseLike } from "../src/types"
import { create_wrangler_d1_resolver } from "../src/wrangler"

function create_fake_database(): D1DatabaseLike {
  return {
    async batch() {
      return []
    },
    prepare() {
      throw new Error("unused")
    }
  }
}

describe("Wrangler D1 resolver", () => {
  it("retries platform proxy initialization after a rejection", async () => {
    let calls = 0
    const database = create_fake_database()
    const resolver = create_wrangler_d1_resolver({
      binding_name: "DB",
      config_path: "/tmp/project/wrangler.jsonc",
      get_platform_proxy: async () => {
        calls += 1

        if (calls === 1) {
          throw new Error("Wrangler failed to initialize")
        }

        return {
          async dispose() {},
          env: {
            DB: database
          }
        }
      },
      persist_to: "/tmp/project/.wrangler/state/v3"
    })

    await expect(resolver.resolve_database()).rejects.toThrow("Wrangler failed to initialize")
    await expect(resolver.resolve_database()).resolves.toBe(database)
    expect(calls).toBe(2)
  })
})
