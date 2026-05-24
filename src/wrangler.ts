import type { D1DatabaseLike } from "./types"

type local_platform_proxy = {
  readonly dispose: () => Promise<void>
  readonly env: Record<string, unknown>
}

type get_platform_proxy = (options: {
  readonly configPath: string
  readonly persist: {
    readonly path: string
  }
  readonly remoteBindings: false
}) => Promise<local_platform_proxy>

export type WranglerD1ResolverOptions = {
  readonly binding_name: string
  readonly config_path: string
  readonly get_platform_proxy?: get_platform_proxy
  readonly persist_to: string
}

function is_d1_database_like(value: unknown): value is D1DatabaseLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { readonly prepare?: unknown }).prepare === "function" &&
    typeof (value as { readonly batch?: unknown }).batch === "function"
  )
}

export function create_wrangler_d1_resolver(options: WranglerD1ResolverOptions) {
  // Keep one Wrangler platform proxy alive per owner process.  Re-resolving it per
  // request can recreate the local D1 ownership split this package exists to avoid.
  let platform_proxy_promise: Promise<local_platform_proxy> | undefined

  async function resolve_platform_proxy() {
    if (!platform_proxy_promise) {
      platform_proxy_promise = (async () => {
        const getPlatformProxy =
          options.get_platform_proxy ??
          (
            (await import("wrangler")) as unknown as {
              readonly getPlatformProxy: get_platform_proxy
            }
          ).getPlatformProxy

        return getPlatformProxy({
          configPath: options.config_path,
          persist: {
            path: options.persist_to
          },
          remoteBindings: false
        })
      })().catch((error: unknown) => {
        platform_proxy_promise = undefined
        throw error
      })
    }

    return platform_proxy_promise
  }

  return {
    dispose: async () => {
      const platform_proxy = await platform_proxy_promise
      platform_proxy_promise = undefined
      await platform_proxy?.dispose()
    },
    resolve_database: async () => {
      const platform_proxy = await resolve_platform_proxy()
      const database = platform_proxy.env[options.binding_name]

      if (!is_d1_database_like(database)) {
        throw new Error(
          `Missing D1 binding "${options.binding_name}" from Wrangler platform proxy.`
        )
      }

      return database
    }
  }
}
