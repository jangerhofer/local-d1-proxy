#!/usr/bin/env bun
import { resolve } from "node:path"

import { create_d1_http_proxy_server } from "./server"
import {
  default_service_label,
  install_service,
  type ProxyServeOptions,
  status_service,
  uninstall_service
} from "./service"
import { parse_integer_range_option } from "./option-parsing"
import { create_wrangler_d1_resolver } from "./wrangler"

type parsed_args = {
  readonly options: Map<string, string | true>
  readonly positionals: readonly string[]
}

const default_host = "127.0.0.1"
const default_port = 8789
const default_binding = "DB"

function parse_args(args: readonly string[]): parsed_args {
  const options = new Map<string, string | true>()
  const positionals: string[] = []

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!

    if (!token.startsWith("--")) {
      positionals.push(token)
      continue
    }

    const key = token.slice(2)
    const next = args[index + 1]
    if (!next || next.startsWith("--")) {
      options.set(key, true)
      continue
    }

    options.set(key, next)
    index += 1
  }

  return {
    options,
    positionals
  }
}

function get_option(options: Map<string, string | true>, key: string) {
  const value = options.get(key)
  if (value === true) {
    throw new Error(`Expected --${key} to include a value.`)
  }

  return value
}

export function parse_port(value: string | undefined) {
  return parse_integer_range_option({
    fallback: default_port,
    key: "port",
    max: 65535,
    min: 1,
    raw: value
  })
}

function resolve_serve_options(options: Map<string, string | true>): ProxyServeOptions {
  const project_dir = resolve(get_option(options, "project-dir") ?? process.cwd())

  return {
    binding_name: get_option(options, "binding") ?? default_binding,
    config_path: resolve(project_dir, get_option(options, "config") ?? "wrangler.jsonc"),
    host: get_option(options, "host") ?? default_host,
    persist_to: resolve(project_dir, get_option(options, "persist-to") ?? ".wrangler/state/v3"),
    port: parse_port(get_option(options, "port")),
    project_dir
  }
}

function help() {
  return [
    "local-d1-proxy",
    "",
    "Usage:",
    "  local-d1-proxy serve [options]",
    "  local-d1-proxy install-service [options]",
    "  local-d1-proxy uninstall-service [--label value]",
    "  local-d1-proxy status-service [--label value]",
    "",
    "Options:",
    "  --project-dir path  Project directory. Default: current directory.",
    "  --config path       Wrangler config path. Default: wrangler.jsonc.",
    "  --persist-to path   Wrangler local persist v3 path. Default: .wrangler/state/v3.",
    "  --binding value     D1 binding name. Default: DB.",
    "  --host value        Host to bind. Default: 127.0.0.1.",
    "  --port value        Port to bind. Default: 8789.",
    "  --label value       macOS launchd label for service commands."
  ].join("\n")
}

async function run_serve(options: ProxyServeOptions) {
  const resolver = create_wrangler_d1_resolver({
    binding_name: options.binding_name,
    config_path: options.config_path,
    persist_to: options.persist_to
  })
  const server = create_d1_http_proxy_server({
    resolve_database: resolver.resolve_database
  })
  const proxy_url = `http://${options.host}:${options.port}`

  await new Promise<void>((resolve_shutdown, reject_start) => {
    const shutdown = () => {
      server.close(() => {
        void resolver
          .dispose()
          .catch(() => undefined)
          .finally(() => resolve_shutdown())
      })
    }

    server.on("error", reject_start)
    process.once("SIGINT", shutdown)
    process.once("SIGTERM", shutdown)
    server.listen(options.port, options.host, () => {
      console.log(`Local D1 proxy listening on ${proxy_url}`)
      console.log(`Binding: ${options.binding_name}`)
      console.log(`Config: ${options.config_path}`)
      console.log(`Persist: ${options.persist_to}`)
    })
  })
}

async function main() {
  const parsed = parse_args(process.argv.slice(2))
  const command = parsed.positionals[0]

  if (!command || command === "help" || parsed.options.has("help")) {
    console.log(help())
    return
  }

  if (command === "serve") {
    await run_serve(resolve_serve_options(parsed.options))
    return
  }

  if (command === "install-service") {
    const options = resolve_serve_options(parsed.options)
    const label = get_option(parsed.options, "label") ?? default_service_label(options.project_dir)
    const paths = await install_service({
      ...options,
      label
    })

    console.log(`Installed ${label}`)
    console.log(`Plist: ${paths.plist_path}`)
    console.log(`Stdout: ${paths.stdout_path}`)
    console.log(`Stderr: ${paths.stderr_path}`)
    return
  }

  if (command === "uninstall-service") {
    const project_dir = resolve(get_option(parsed.options, "project-dir") ?? process.cwd())
    const label = get_option(parsed.options, "label") ?? default_service_label(project_dir)
    const paths = await uninstall_service(label)

    console.log(`Removed ${label}`)
    console.log(`Plist: ${paths.plist_path}`)
    return
  }

  if (command === "status-service") {
    const project_dir = resolve(get_option(parsed.options, "project-dir") ?? process.cwd())
    const label = get_option(parsed.options, "label") ?? default_service_label(project_dir)
    await status_service(label)
    return
  }

  throw new Error(`Unknown command "${command}"`)
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
