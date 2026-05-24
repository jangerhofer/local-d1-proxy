import { describe, expect, it } from "bun:test"
import type { IncomingMessage, ServerResponse } from "node:http"

import { execute_d1_proxy_request, handle_d1_http_proxy_request } from "../src/server"
import type { D1DatabaseLike, D1ExecutionResult, D1PreparedStatementLike } from "../src/types"

class fake_prepared_statement implements D1PreparedStatementLike {
  constructor(
    readonly sql: string,
    readonly params: readonly unknown[] = []
  ) {}

  bind(...values: readonly unknown[]) {
    return new fake_prepared_statement(this.sql, values)
  }

  async all<T extends Record<string, unknown>>() {
    return {
      results: [
        {
          method: "all",
          params: this.params,
          sql: this.sql
        }
      ] as unknown as T[],
      success: true
    }
  }

  async first<T = unknown>(column_name?: string) {
    return {
      column_name,
      params: this.params,
      sql: this.sql
    } as T
  }

  async raw<T = unknown>(options?: unknown) {
    return {
      options,
      params: this.params,
      sql: this.sql
    } as T
  }

  async run<T extends Record<string, unknown>>() {
    return {
      meta: {
        method: "run",
        params: this.params,
        sql: this.sql
      },
      success: true
    } as D1ExecutionResult<T>
  }
}

function create_fake_database(): D1DatabaseLike {
  return {
    async batch<T extends Record<string, unknown>>(statements: readonly D1PreparedStatementLike[]) {
      return Promise.all(statements.map((statement) => statement.run<T>()))
    },
    prepare(sql) {
      return new fake_prepared_statement(sql)
    }
  }
}

function make_request(input: {
  readonly body?: unknown
  readonly method: string
  readonly url: string
}) {
  const body =
    input.body === undefined
      ? undefined
      : Buffer.from(typeof input.body === "string" ? input.body : JSON.stringify(input.body))

  return {
    method: input.method,
    url: input.url,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) {
        yield body
      }
    }
  } as IncomingMessage
}

function make_response() {
  const response = {
    body: "",
    headers: undefined as unknown,
    status: 0,
    end(body: string) {
      this.body = body
    },
    writeHead(status: number, headers: unknown) {
      this.status = status
      this.headers = headers
    }
  }

  return response as typeof response & ServerResponse
}

describe("D1 HTTP proxy server", () => {
  it("executes single D1 operations", async () => {
    const result = await execute_d1_proxy_request(() => create_fake_database(), {
      method: "all",
      params: ["example"],
      sql: "select ? as value"
    })

    expect(result).toEqual({
      results: [
        {
          method: "all",
          params: ["example"],
          sql: "select ? as value"
        }
      ],
      success: true
    })
  })

  it("executes D1 batches", async () => {
    const result = await execute_d1_proxy_request(() => create_fake_database(), {
      method: "batch",
      statements: [
        {
          params: ["a"],
          sql: "insert into events (id) values (?)"
        },
        {
          params: ["b"],
          sql: "insert into events (id) values (?)"
        }
      ]
    })

    expect(result).toEqual([
      {
        meta: {
          method: "run",
          params: ["a"],
          sql: "insert into events (id) values (?)"
        },
        success: true
      },
      {
        meta: {
          method: "run",
          params: ["b"],
          sql: "insert into events (id) values (?)"
        },
        success: true
      }
    ])
  })

  it("serves health and HTTP D1 requests", async () => {
    let resolve_count = 0
    const options = {
      resolve_database: () => {
        resolve_count += 1
        return create_fake_database()
      }
    }
    const health_response = make_response()

    await handle_d1_http_proxy_request(
      options,
      make_request({
        method: "GET",
        url: "/health"
      }),
      health_response
    )

    expect(health_response.status).toBe(200)
    expect(JSON.parse(health_response.body)).toEqual({
      ok: true,
      result: {
        ready: true
      }
    })
    expect(resolve_count).toBe(1)

    const d1_response = make_response()
    await handle_d1_http_proxy_request(
      options,
      make_request({
        body: {
          method: "first",
          params: [7],
          sql: "select ? as value"
        },
        method: "POST",
        url: "/d1"
      }),
      d1_response
    )

    expect(d1_response.status).toBe(200)
    expect(JSON.parse(d1_response.body)).toEqual({
      ok: true,
      result: {
        params: [7],
        sql: "select ? as value"
      }
    })
    expect(resolve_count).toBe(2)
  })

  it("reports unhealthy when D1 cannot be resolved", async () => {
    const health_response = make_response()

    await handle_d1_http_proxy_request(
      {
        resolve_database: () => {
          throw new Error("D1 binding is unavailable")
        }
      },
      make_request({
        method: "GET",
        url: "/health"
      }),
      health_response
    )

    expect(health_response.status).toBe(503)
    expect(JSON.parse(health_response.body)).toEqual({
      error: "D1 binding is unavailable",
      ok: false
    })
  })

  it("returns 400 for malformed D1 proxy payloads", async () => {
    const invalid_json_response = make_response()

    await handle_d1_http_proxy_request(
      {
        resolve_database: () => create_fake_database()
      },
      make_request({
        body: "{",
        method: "POST",
        url: "/d1"
      }),
      invalid_json_response
    )

    expect(invalid_json_response.status).toBe(400)
    expect(JSON.parse(invalid_json_response.body)).toEqual({
      error: "Expected request body to be valid JSON.",
      ok: false
    })

    const invalid_shape_response = make_response()

    await handle_d1_http_proxy_request(
      {
        resolve_database: () => create_fake_database()
      },
      make_request({
        body: {
          method: "all",
          params: []
        },
        method: "POST",
        url: "/d1"
      }),
      invalid_shape_response
    )

    expect(invalid_shape_response.status).toBe(400)
    expect(JSON.parse(invalid_shape_response.body)).toEqual({
      error: "Expected D1 proxy statement sql to be a string.",
      ok: false
    })
  })

  it("returns 400 for oversized D1 proxy payloads", async () => {
    const response = make_response()

    await handle_d1_http_proxy_request(
      {
        resolve_database: () => create_fake_database()
      },
      make_request({
        body: "x".repeat(1_048_577),
        method: "POST",
        url: "/d1"
      }),
      response
    )

    expect(response.status).toBe(400)
    expect(JSON.parse(response.body)).toEqual({
      error: "Expected request body to be 1048576 bytes or smaller.",
      ok: false
    })
  })
})
