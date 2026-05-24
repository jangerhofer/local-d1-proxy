import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"

export type ProxyServeOptions = {
  readonly binding_name: string
  readonly config_path: string
  readonly host: string
  readonly persist_to: string
  readonly port: number
  readonly project_dir: string
}

export type ServiceOptions = ProxyServeOptions & {
  readonly label: string
}

const launch_agents_dir = join(homedir(), "Library", "LaunchAgents")
const launch_agent_logs_dir = join(homedir(), "Library", "Logs", "local-d1-proxy")

function escape_xml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

export function slugify_label_part(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function path_hash_label_part(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 8)
}

export function default_service_label(project_dir: string) {
  const project_path = resolve(project_dir)
  const project_name = slugify_label_part(basename(project_path)) || "project"
  return `dev.local-d1-proxy.${project_name}.${path_hash_label_part(project_path)}`
}

function service_paths(label: string) {
  return {
    plist_path: join(launch_agents_dir, `${label}.plist`),
    stderr_path: join(launch_agent_logs_dir, `${label}.err.log`),
    stdout_path: join(launch_agent_logs_dir, `${label}.out.log`)
  }
}

function cli_path() {
  return new URL("./cli.ts", import.meta.url).pathname
}

function service_program_arguments(options: ProxyServeOptions) {
  return [
    process.execPath,
    "run",
    cli_path(),
    "serve",
    "--project-dir",
    options.project_dir,
    "--config",
    options.config_path,
    "--persist-to",
    options.persist_to,
    "--binding",
    options.binding_name,
    "--host",
    options.host,
    "--port",
    String(options.port)
  ]
}

export function render_launch_agent_plist(options: ServiceOptions) {
  const paths = service_paths(options.label)
  const program_arguments = service_program_arguments(options)
    .map((argument) => `    <string>${escape_xml(argument)}</string>`)
    .join("\n")

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    `  <key>Label</key>`,
    `  <string>${escape_xml(options.label)}</string>`,
    `  <key>ProgramArguments</key>`,
    `  <array>`,
    program_arguments,
    `  </array>`,
    `  <key>RunAtLoad</key>`,
    `  <true/>`,
    `  <key>KeepAlive</key>`,
    `  <true/>`,
    `  <key>WorkingDirectory</key>`,
    `  <string>${escape_xml(options.project_dir)}</string>`,
    `  <key>StandardOutPath</key>`,
    `  <string>${escape_xml(paths.stdout_path)}</string>`,
    `  <key>StandardErrorPath</key>`,
    `  <string>${escape_xml(paths.stderr_path)}</string>`,
    `</dict>`,
    `</plist>`,
    ``
  ].join("\n")
}

async function run_command(command: string, args: readonly string[]) {
  const child = spawn(command, [...args], {
    stdio: "inherit"
  })

  const exit_code = await new Promise<number | null>((resolve_exit) => {
    child.on("exit", resolve_exit)
  })

  if (exit_code !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${exit_code}`)
  }
}

function current_launchd_domain() {
  if (process.platform !== "darwin") {
    throw new Error("launchd services are only supported on macOS.")
  }

  if (process.getuid === undefined) {
    throw new Error("Unable to resolve current user id.")
  }

  return `gui/${process.getuid()}`
}

export async function install_service(options: ServiceOptions) {
  const paths = service_paths(options.label)
  const domain = current_launchd_domain()

  await mkdir(launch_agents_dir, { recursive: true })
  await mkdir(launch_agent_logs_dir, { recursive: true })
  await writeFile(paths.plist_path, render_launch_agent_plist(options), "utf8")

  await run_command("launchctl", ["bootout", domain, paths.plist_path]).catch(() => undefined)
  await run_command("launchctl", ["bootstrap", domain, paths.plist_path])
  await run_command("launchctl", ["enable", `${domain}/${options.label}`])
  await run_command("launchctl", ["kickstart", "-k", "-p", `${domain}/${options.label}`])

  return paths
}

export async function uninstall_service(label: string) {
  const paths = service_paths(label)
  const domain = current_launchd_domain()

  await run_command("launchctl", ["bootout", domain, paths.plist_path]).catch(() => undefined)
  await rm(paths.plist_path, { force: true })

  return paths
}

export async function status_service(label: string) {
  const domain = current_launchd_domain()
  await run_command("launchctl", ["print", `${domain}/${label}`])
}
