import type {
  D1DatabaseLike,
  D1ExecutionResult,
  D1PreparedStatementLike,
  D1ProxyRequest,
  D1ProxyResponse,
  D1ProxyStatement
} from "./types"

type proxy_fetch = typeof fetch

function preview_response_body(text: string) {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (normalized.length === 0) {
    return "<empty body>"
  }

  return normalized.length > 200 ? `${normalized.slice(0, 200)}...` : normalized
}

function parse_proxy_response(text: string, status: number): D1ProxyResponse {
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch {
    throw new Error(
      `D1 proxy returned non-JSON response with status ${status}: ${preview_response_body(text)}`
    )
  }

  if (typeof value !== "object" || value === null || !("ok" in value)) {
    throw new Error(
      `D1 proxy returned invalid response with status ${status}: ${preview_response_body(text)}`
    )
  }

  const body = value as {
    readonly error?: unknown
    readonly ok?: unknown
    readonly result?: unknown
  }

  if (body.ok === false) {
    if (typeof body.error !== "string") {
      throw new Error(
        `D1 proxy returned invalid error response with status ${status}: ${preview_response_body(text)}`
      )
    }

    return {
      error: body.error,
      ok: false
    }
  }

  if (body.ok !== true || !("result" in body)) {
    throw new Error(
      `D1 proxy returned invalid success response with status ${status}: ${preview_response_body(text)}`
    )
  }

  return {
    ok: true,
    result: body.result
  }
}

export function normalize_d1_proxy_url(url: string) {
  return url.replace(/\/+$/, "")
}

export async function execute_d1_http_proxy_fetch_request(
  proxy_url: string,
  request: D1ProxyRequest,
  fetch_impl: proxy_fetch = fetch
) {
  const response = await fetch_impl(`${normalize_d1_proxy_url(proxy_url)}/d1`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(request)
  })
  const text = await response.text()
  const body = parse_proxy_response(text, response.status)

  if (!response.ok || !body.ok) {
    throw new Error(body.ok ? `D1 proxy failed with status ${response.status}` : body.error)
  }

  return body.result
}

class d1_http_proxy_prepared_statement implements D1PreparedStatementLike {
  readonly #fetch_impl: proxy_fetch
  readonly #params: readonly unknown[]
  readonly #proxy_url: string
  readonly #sql: string

  constructor(input: {
    readonly fetch_impl: proxy_fetch
    readonly params?: readonly unknown[]
    readonly proxy_url: string
    readonly sql: string
  }) {
    this.#fetch_impl = input.fetch_impl
    this.#params = input.params ?? []
    this.#proxy_url = input.proxy_url
    this.#sql = input.sql
  }

  bind(...params: readonly unknown[]) {
    return new d1_http_proxy_prepared_statement({
      fetch_impl: this.#fetch_impl,
      params,
      proxy_url: this.#proxy_url,
      sql: this.#sql
    })
  }

  to_proxy_statement(): D1ProxyStatement {
    return {
      params: this.#params,
      sql: this.#sql
    }
  }

  all<T extends Record<string, unknown>>() {
    return execute_d1_http_proxy_fetch_request(
      this.#proxy_url,
      {
        method: "all",
        params: this.#params,
        sql: this.#sql
      },
      this.#fetch_impl
    ) as Promise<D1ExecutionResult<T>>
  }

  first<T = unknown>(column_name?: string) {
    return execute_d1_http_proxy_fetch_request(
      this.#proxy_url,
      {
        column_name,
        method: "first",
        params: this.#params,
        sql: this.#sql
      },
      this.#fetch_impl
    ) as Promise<T | null>
  }

  raw<T = unknown>(options?: unknown) {
    return execute_d1_http_proxy_fetch_request(
      this.#proxy_url,
      {
        method: "raw",
        options,
        params: this.#params,
        sql: this.#sql
      },
      this.#fetch_impl
    ) as Promise<T>
  }

  run<T extends Record<string, unknown>>() {
    return execute_d1_http_proxy_fetch_request(
      this.#proxy_url,
      {
        method: "run",
        params: this.#params,
        sql: this.#sql
      },
      this.#fetch_impl
    ) as Promise<D1ExecutionResult<T>>
  }
}

export function make_d1_http_proxy_database(input: {
  readonly fetch_impl?: proxy_fetch
  readonly proxy_url: string
}): D1DatabaseLike {
  const fetch_impl = input.fetch_impl ?? fetch
  const proxy_url = normalize_d1_proxy_url(input.proxy_url)

  return {
    batch: <T extends Record<string, unknown>>(statements: readonly D1PreparedStatementLike[]) =>
      execute_d1_http_proxy_fetch_request(
        proxy_url,
        {
          method: "batch",
          statements: statements.map((statement) => {
            // Batch requests need SQL and params by value.  A prepared statement
            // from another D1 implementation cannot be serialized safely here.
            if (!(statement instanceof d1_http_proxy_prepared_statement)) {
              throw new Error("D1 proxy batch expects statements prepared by this proxy client.")
            }

            return statement.to_proxy_statement()
          })
        },
        fetch_impl
      ) as Promise<D1ExecutionResult<T>[]>,
    prepare: (sql: string) =>
      new d1_http_proxy_prepared_statement({
        fetch_impl,
        proxy_url,
        sql
      })
  }
}
