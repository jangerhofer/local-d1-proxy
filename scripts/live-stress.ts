#!/usr/bin/env bun
import { spawn } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { make_d1_http_proxy_database } from "../src/client"
import { parse_positive_integer_option } from "../src/option-parsing"
import { create_d1_http_proxy_server } from "../src/server"
import type { D1DatabaseLike } from "../src/types"
import { create_wrangler_d1_resolver } from "../src/wrangler"

type options = {
  readonly batch_size: number
  readonly binding_name: string
  readonly keep_temp: boolean
  readonly markdown_path?: string
  readonly read_iterations: number
  readonly write_batches: number
}

type child_role = "direct-reader" | "direct-writer" | "proxy-reader" | "proxy-writer"

type child_stats = {
  readonly duration_ms: number
  readonly error_samples: readonly string[]
  readonly failures: number
  readonly operations: number
  readonly role: child_role
}

type scenario_result = {
  readonly count_error?: string
  readonly duration_ms: number
  readonly final_rows: number | null
  readonly name: "direct-multi-owner" | "proxy-owned"
  readonly reader: child_stats
  readonly writer: child_stats
}

const script_path = fileURLToPath(import.meta.url)

function parse_args(argv: readonly string[]) {
  const values = new Map<string, string | true>()

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected positional argument "${token}".`)
    }

    const key = token.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith("--")) {
      values.set(key, true)
      continue
    }

    values.set(key, next)
    index += 1
  }

  return values
}

function get_string(values: Map<string, string | true>, key: string) {
  const value = values.get(key)
  if (value === true) {
    throw new Error(`Expected --${key} to include a value.`)
  }

  return value
}

function get_number(values: Map<string, string | true>, key: string, fallback: number) {
  return parse_positive_integer_option({
    fallback,
    key,
    raw: get_string(values, key)
  })
}

function resolve_options(values: Map<string, string | true>): options {
  return {
    batch_size: get_number(values, "batch-size", 10),
    binding_name: get_string(values, "binding") ?? "DB",
    keep_temp: values.has("keep-temp"),
    markdown_path: get_string(values, "markdown"),
    read_iterations: get_number(values, "read-iterations", 400),
    write_batches: get_number(values, "write-batches", 100)
  }
}

async function write_fixture_project(project_dir: string, binding_name: string) {
  await mkdir(project_dir, { recursive: true })
  await writeFile(
    join(project_dir, "wrangler.jsonc"),
    JSON.stringify(
      {
        compatibility_date: "2025-01-01",
        d1_databases: [
          {
            binding: binding_name,
            database_id: "00000000-0000-0000-0000-000000000001",
            database_name: "local-d1-proxy-live-stress"
          }
        ],
        name: "local-d1-proxy-live-stress"
      },
      null,
      2
    ),
    "utf8"
  )
}

async function with_database<T>(
  input: {
    readonly binding_name: string
    readonly config_path: string
    readonly persist_to: string
  },
  f: (database: D1DatabaseLike) => Promise<T>
) {
  const resolver = create_wrangler_d1_resolver(input)

  try {
    return await f(await resolver.resolve_database())
  } finally {
    await resolver.dispose()
  }
}

async function reset_database(input: {
  readonly binding_name: string
  readonly config_path: string
  readonly persist_to: string
}) {
  await with_database(input, async (database) => {
    await database.prepare("drop table if exists stress_events").run()
    await database
      .prepare(
        "create table stress_events (id integer primary key autoincrement, writer_id text not null, sequence integer not null, payload text not null, created_at text not null default current_timestamp)"
      )
      .run()
    await database
      .prepare("create index stress_events_writer_sequence_idx on stress_events (writer_id, sequence)")
      .run()
  })
}

async function count_rows(database: D1DatabaseLike) {
  const row = await database
    .prepare("select count(*) as total from stress_events")
    .first<{ readonly total: number }>()
  return Number(row?.total ?? 0)
}

function error_message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

async function run_writer(database: D1DatabaseLike, input: options, role: child_role) {
  const started_at = performance.now()
  const error_samples: string[] = []
  let operations = 0
  let failures = 0

  for (let batch = 0; batch < input.write_batches; batch += 1) {
    const statements = Array.from({ length: input.batch_size }, (_, offset) => {
      const sequence = batch * input.batch_size + offset
      return database
        .prepare("insert into stress_events (writer_id, sequence, payload) values (?, ?, ?)")
        .bind(role, sequence, `payload-${sequence}-${"x".repeat(128)}`)
    })

    try {
      await database.batch(statements)
      operations += statements.length
    } catch (error) {
      failures += statements.length
      if (error_samples.length < 5) {
        error_samples.push(error_message(error))
      }
    }
  }

  return {
    duration_ms: Math.round(performance.now() - started_at),
    error_samples,
    failures,
    operations,
    role
  }
}

async function run_reader(database: D1DatabaseLike, input: options, role: child_role) {
  const started_at = performance.now()
  const error_samples: string[] = []
  let operations = 0
  let failures = 0

  for (let index = 0; index < input.read_iterations; index += 1) {
    try {
      await database
        .prepare(
          "select writer_id, count(*) as total, max(sequence) as max_sequence from stress_events group by writer_id order by writer_id"
        )
        .all()
      operations += 1
    } catch (error) {
      failures += 1
      if (error_samples.length < 5) {
        error_samples.push(error_message(error))
      }
    }
  }

  return {
    duration_ms: Math.round(performance.now() - started_at),
    error_samples,
    failures,
    operations,
    role
  }
}

async function run_child(values: Map<string, string | true>) {
  const role = get_string(values, "role") as child_role | undefined
  if (
    role !== "direct-reader" &&
    role !== "direct-writer" &&
    role !== "proxy-reader" &&
    role !== "proxy-writer"
  ) {
    throw new Error(`Unknown child role "${String(role)}".`)
  }

  const input = resolve_options(values)
  const proxy_url = get_string(values, "proxy-url")

  if (role.startsWith("proxy-")) {
    if (!proxy_url) {
      throw new Error(`Expected --proxy-url for ${role}.`)
    }

    const database = make_d1_http_proxy_database({ proxy_url })
    const stats = role === "proxy-writer" ? await run_writer(database, input, role) : await run_reader(database, input, role)
    console.log(JSON.stringify(stats))
    return
  }

  const config_path = get_string(values, "config")
  const persist_to = get_string(values, "persist-to")

  if (!config_path || !persist_to) {
    throw new Error(`Expected --config and --persist-to for ${role}.`)
  }

  await with_database(
    {
      binding_name: input.binding_name,
      config_path,
      persist_to
    },
    async (database) => {
      const stats =
        role === "direct-writer" ? await run_writer(database, input, role) : await run_reader(database, input, role)
      console.log(JSON.stringify(stats))
    }
  )
}

function spawn_child(args: readonly string[]) {
  const role_index = args.indexOf("--role")
  const role = args[role_index + 1] as child_role | undefined
  const child = spawn(process.execPath, [script_path, ...args], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"]
  })
  let stdout = ""
  let stderr = ""

  child.stdout.on("data", (chunk) => {
    stdout += String(chunk)
  })
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk)
  })

  const started_at = performance.now()

  return new Promise<child_stats>((resolve, reject) => {
    child.on("error", reject)
    child.on("exit", (code) => {
      if (code !== 0) {
        resolve({
          duration_ms: Math.round(performance.now() - started_at),
          error_samples: [
            `Child exited with ${code}.${
              stderr.trim().length > 0 ? ` ${stderr.trim().replaceAll(/\s+/g, " ").slice(0, 500)}` : ""
            }`
          ],
          failures: 1,
          operations: 0,
          role: role ?? "direct-reader"
        })
        return
      }

      const line = stdout
        .trim()
        .split("\n")
        .reverse()
        .find((candidate) => candidate.trim().startsWith("{"))

      if (!line) {
        resolve({
          duration_ms: Math.round(performance.now() - started_at),
          error_samples: [`Child did not emit JSON stats. ${stderr.trim().replaceAll(/\s+/g, " ").slice(0, 500)}`],
          failures: 1,
          operations: 0,
          role: role ?? "direct-reader"
        })
        return
      }

      resolve(JSON.parse(line) as child_stats)
    })
  })
}

async function run_pair(input: {
  readonly count_rows: () => Promise<number>
  readonly name: scenario_result["name"]
  readonly reader_args: readonly string[]
  readonly writer_args: readonly string[]
}) {
  const started_at = performance.now()
  const [writer, reader] = await Promise.all([spawn_child(input.writer_args), spawn_child(input.reader_args)])
  let final_rows: number | null = null
  let count_error: string | undefined

  try {
    final_rows = await input.count_rows()
  } catch (error) {
    count_error = error_message(error)
  }

  return {
    count_error,
    duration_ms: Math.round(performance.now() - started_at),
    final_rows,
    name: input.name,
    reader,
    writer
  }
}

async function run_direct_scenario(input: {
  readonly binding_name: string
  readonly config_path: string
  readonly options: options
  readonly persist_to: string
}) {
  await reset_database(input)

  const shared_args = [
    "--config",
    input.config_path,
    "--persist-to",
    input.persist_to,
    "--binding",
    input.binding_name,
    "--write-batches",
    String(input.options.write_batches),
    "--batch-size",
    String(input.options.batch_size),
    "--read-iterations",
    String(input.options.read_iterations)
  ]

  return run_pair({
    count_rows: () => with_database(input, count_rows),
    name: "direct-multi-owner",
    reader_args: ["--role", "direct-reader", ...shared_args],
    writer_args: ["--role", "direct-writer", ...shared_args]
  })
}

async function listen(server: ReturnType<typeof create_d1_http_proxy_server>) {
  return new Promise<string>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (typeof address !== "object" || address === null) {
        reject(new Error("Unable to resolve proxy server address."))
        return
      }

      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
}

async function run_proxy_scenario(input: {
  readonly binding_name: string
  readonly config_path: string
  readonly options: options
  readonly persist_to: string
}) {
  await reset_database(input)

  const resolver = create_wrangler_d1_resolver(input)
  const server = create_d1_http_proxy_server({
    resolve_database: resolver.resolve_database
  })

  try {
    await resolver.resolve_database()
    const proxy_url = await listen(server)
    const shared_args = [
      "--proxy-url",
      proxy_url,
      "--binding",
      input.binding_name,
      "--write-batches",
      String(input.options.write_batches),
      "--batch-size",
      String(input.options.batch_size),
      "--read-iterations",
      String(input.options.read_iterations)
    ]

    return await run_pair({
      count_rows: async () => count_rows(await resolver.resolve_database()),
      name: "proxy-owned",
      reader_args: ["--role", "proxy-reader", ...shared_args],
      writer_args: ["--role", "proxy-writer", ...shared_args]
    })
  } finally {
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    }
    await resolver.dispose()
  }
}

async function read_package_version(name: string) {
  const path = join(process.cwd(), "node_modules", name, "package.json")
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as { readonly version?: string }
    return value.version ?? "unknown"
  } catch {
    return "unknown"
  }
}

function format_duration(ms: number) {
  return `${(ms / 1000).toFixed(2)}s`
}

function format_scenario_table(results: readonly scenario_result[]) {
  return [
    "| Path | Writer operations | Writer failures | Reader operations | Reader failures | Final rows | Duration |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...results.map((result) =>
      [
        `| ${result.name}`,
        result.writer.operations,
        result.writer.failures,
        result.reader.operations,
        result.reader.failures,
        result.final_rows ?? "n/a",
        `${format_duration(result.duration_ms)} |`
      ].join(" | ")
    )
  ].join("\n")
}

function format_errors(results: readonly scenario_result[]) {
  const summarize = (sample: string) => sample.split("\n")[0]!.trim()
  const rows = results.flatMap((result) =>
    [
      ...(result.count_error ? [`- ${result.name} row count: ${summarize(result.count_error)}`] : []),
      ...[result.writer, result.reader].flatMap((stats) =>
        stats.error_samples.map((sample) => `- ${result.name} ${stats.role}: ${summarize(sample)}`)
      )
    ]
  )

  return rows.length > 0 ? `Only the first line of each captured error is shown.\n\n${rows.join("\n")}` : "- None captured."
}

async function render_markdown(input: {
  readonly bun_version: string
  readonly command: string
  readonly results: readonly scenario_result[]
  readonly temp_root: string
  readonly timestamp: string
  readonly workload: options
  readonly wrangler_version: string
}) {
  const direct = input.results.find((result) => result.name === "direct-multi-owner")
  const proxy = input.results.find((result) => result.name === "proxy-owned")
  const direct_observation =
    direct === undefined
      ? "No direct control result was captured."
      : direct.reader.failures + direct.writer.failures > 0
        ? `On this run, the direct control reported ${direct.writer.failures} writer failures and ${direct.reader.failures} reader failures; ${direct.final_rows ?? "unknown"} rows survived.`
        : "The direct control did not fail in this run.  Re-run with a larger workload before treating that as meaningful."
  const proxy_observation =
    proxy === undefined
      ? "No proxy result was captured."
      : proxy.reader.failures + proxy.writer.failures === 0
        ? `The proxy run reported no reader or writer failures and finished with ${proxy.final_rows ?? "unknown"} rows, matching the ${proxy.writer.operations} successful inserts.`
        : `The proxy path still failed: ${proxy.writer.failures} writer failures and ${proxy.reader.failures} reader failures.`

  return `# Local D1 Stress Run

Run: ${input.timestamp}

Command:

\`\`\`bash
${input.command}
\`\`\`

Environment:

- Bun ${input.bun_version}
- Wrangler ${input.wrangler_version}
- Temporary fixture project removed after the run unless \`--keep-temp\` was used

Fixture:

- Writer: ${input.workload.write_batches} batches with ${input.workload.batch_size} inserts per batch
- Reader: ${input.workload.read_iterations} aggregate reads
- Binding: \`${input.workload.binding_name}\`

## Results

${format_scenario_table(input.results)}

## Failure Samples

${format_errors(input.results)}

## Notes

${direct_observation}  ${proxy_observation}

The useful comparison here is ownership, not throughput.  The first run starts separate Wrangler/Miniflare D1 owners for the reader and writer.  The second run keeps one local D1 owner alive behind the proxy and sends both processes over HTTP.
`
}

async function main() {
  const values = parse_args(process.argv.slice(2))

  if (values.has("role")) {
    await run_child(values)
    return
  }

  const input = resolve_options(values)
  const temp_root = await mkdtemp(join(tmpdir(), "local-d1-proxy-live-"))
  const project_dir = join(temp_root, "project")
  const direct_persist_to = join(temp_root, "direct-state", "v3")
  const proxy_persist_to = join(temp_root, "proxy-state", "v3")
  const config_path = join(project_dir, "wrangler.jsonc")
  const started_at = new Date()

  try {
    await write_fixture_project(project_dir, input.binding_name)
    const direct_input = {
      binding_name: input.binding_name,
      config_path,
      options: input,
      persist_to: direct_persist_to
    }
    const proxy_input = {
      binding_name: input.binding_name,
      config_path,
      options: input,
      persist_to: proxy_persist_to
    }
    const direct = await run_direct_scenario(direct_input)
    const proxy = await run_proxy_scenario(proxy_input)
    const results = [direct, proxy]
    const markdown = await render_markdown({
      bun_version: Bun.version,
      command: `bun run scripts/live-stress.ts --write-batches ${input.write_batches} --batch-size ${input.batch_size} --read-iterations ${input.read_iterations}${input.markdown_path ? ` --markdown ${input.markdown_path}` : ""}`,
      results,
      temp_root,
      timestamp: started_at.toISOString(),
      workload: input,
      wrangler_version: await read_package_version("wrangler")
    })

    if (input.markdown_path) {
      await mkdir(dirname(input.markdown_path), { recursive: true })
      await writeFile(input.markdown_path, markdown, "utf8")
    }

    console.log(
      JSON.stringify(
        {
          results,
          temp_root
        },
        null,
        2
      )
    )
  } finally {
    if (!input.keep_temp) {
      await rm(temp_root, { force: true, recursive: true })
    }
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error_message(error))
    process.exit(1)
  })
}
