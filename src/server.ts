import { createServer, type IncomingMessage, type ServerResponse } from "node:http"

import type {
  D1DatabaseLike,
  D1ProxyRequest,
  D1ProxyResponse,
  D1ProxyStatement
} from "./types"

export type D1ProxyDatabaseResolver = () => D1DatabaseLike | Promise<D1DatabaseLike>

export type D1HttpProxyServerOptions = {
  readonly resolve_database: D1ProxyDatabaseResolver
}

const max_request_body_bytes = 1_048_576

class D1ProxyBadRequestError extends Error {}

function write_json_response(response: ServerResponse, status: number, value: D1ProxyResponse) {
  response.writeHead(status, {
    "Content-Type": "application/json"
  })
  response.end(JSON.stringify(value))
}

async function read_json_request(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let byte_length = 0

  for await (const chunk of request) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk
    byte_length += buffer.byteLength

    if (byte_length > max_request_body_bytes) {
      throw new D1ProxyBadRequestError(
        `Expected request body to be ${max_request_body_bytes} bytes or smaller.`
      )
    }

    chunks.push(buffer)
  }

  const text = Buffer.concat(chunks).toString("utf8")
  if (text.length === 0) {
    throw new D1ProxyBadRequestError("Expected request body to contain JSON.")
  }

  try {
    return JSON.parse(text)
  } catch {
    throw new D1ProxyBadRequestError("Expected request body to be valid JSON.")
  }
}

function assert_proxy_statement(value: unknown): asserts value is D1ProxyStatement {
  if (typeof value !== "object" || value === null) {
    throw new D1ProxyBadRequestError("Expected D1 proxy statement to be an object.")
  }

  const statement = value as {
    readonly params?: unknown
    readonly sql?: unknown
  }

  if (typeof statement.sql !== "string") {
    throw new D1ProxyBadRequestError("Expected D1 proxy statement sql to be a string.")
  }

  if (!Array.isArray(statement.params)) {
    throw new D1ProxyBadRequestError("Expected D1 proxy statement params to be an array.")
  }
}

function assert_proxy_request(value: unknown): asserts value is D1ProxyRequest {
  if (typeof value !== "object" || value === null) {
    throw new D1ProxyBadRequestError("Expected D1 proxy request to be an object.")
  }

  if (typeof (value as { readonly method?: unknown }).method !== "string") {
    throw new D1ProxyBadRequestError("Expected D1 proxy request method to be a string.")
  }
}

function assert_d1_database(value: unknown): asserts value is D1DatabaseLike {
  if (typeof value !== "object" || value === null) {
    throw new Error("Resolved D1 binding is not an object.")
  }

  const database = value as {
    readonly batch?: unknown
    readonly prepare?: unknown
  }

  if (typeof database.prepare !== "function" || typeof database.batch !== "function") {
    throw new Error("Resolved D1 binding does not implement prepare() and batch().")
  }
}

async function resolve_ready_database(resolve_database: D1ProxyDatabaseResolver) {
  const database = await resolve_database()
  assert_d1_database(database)
  return database
}

export async function execute_d1_proxy_request(
  resolve_database: D1ProxyDatabaseResolver,
  payload: D1ProxyRequest
) {
  assert_proxy_request(payload)
  const database = await resolve_ready_database(resolve_database)
  const method = payload.method

  if (method === "batch") {
    if (!Array.isArray(payload.statements)) {
      throw new D1ProxyBadRequestError("Expected D1 proxy batch request to include statements.")
    }

    for (const statement of payload.statements) {
      assert_proxy_statement(statement)
    }

    return database.batch(
      payload.statements.map((statement) =>
        database.prepare(statement.sql).bind(...statement.params)
      )
    )
  }

  if (method !== "all" && method !== "first" && method !== "raw" && method !== "run") {
    throw new D1ProxyBadRequestError(`Unsupported D1 proxy method "${String(method)}".`)
  }

  const params = payload.params ?? []

  assert_proxy_statement({
    params,
    sql: payload.sql
  })

  const statement = database.prepare(payload.sql).bind(...params)

  if (method === "first") {
    return statement.first(payload.column_name)
  }

  return method === "all"
    ? statement.all()
    : method === "raw"
      ? statement.raw(payload.options)
      : statement.run()
}

export async function handle_d1_http_proxy_request(
  options: D1HttpProxyServerOptions,
  request: IncomingMessage,
  response: ServerResponse
) {
  if (request.method === "GET" && request.url === "/health") {
    try {
      // This is readiness, not just liveness: consumers use it to decide whether
      // the proxy can actually serve D1 traffic before they start local work.
      await resolve_ready_database(options.resolve_database)
      write_json_response(response, 200, {
        ok: true,
        result: {
          ready: true
        }
      })
    } catch (error) {
      write_json_response(response, 503, {
        error: error instanceof Error ? error.message : String(error),
        ok: false
      })
    }
    return
  }

  if (request.method !== "POST" || request.url !== "/d1") {
    write_json_response(response, 404, {
      error: "Not found.",
      ok: false
    })
    return
  }

  try {
    const payload = (await read_json_request(request)) as D1ProxyRequest
    const result = await execute_d1_proxy_request(options.resolve_database, payload)
    write_json_response(response, 200, {
      ok: true,
      result
    })
  } catch (error) {
    write_json_response(response, error instanceof D1ProxyBadRequestError ? 400 : 500, {
      error: error instanceof Error ? error.message : String(error),
      ok: false
    })
  }
}

export function create_d1_http_proxy_server(options: D1HttpProxyServerOptions) {
  return createServer((request, response) => {
    void handle_d1_http_proxy_request(options, request, response)
  })
}
