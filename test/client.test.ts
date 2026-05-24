import { describe, expect, it } from "bun:test"

import { make_d1_http_proxy_database } from "../src/client"

function make_fetch_response(result: unknown, status = 200) {
  return new Response(JSON.stringify(result), {
    headers: {
      "Content-Type": "application/json"
    },
    status
  })
}

function make_text_response(body: string, status: number) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain"
    },
    status
  })
}

describe("D1 HTTP proxy client", () => {
  it("sends prepared statement requests to the proxy endpoint", async () => {
    const requests: Array<{ readonly input: RequestInfo | URL; readonly init?: RequestInit }> = []
    const fetch_impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ input, init })
      return make_fetch_response({
        ok: true,
        result: {
          results: [{ value: "example" }],
          success: true
        }
      })
    }) as unknown as typeof fetch

    const database = make_d1_http_proxy_database({
      fetch_impl,
      proxy_url: "http://127.0.0.1:8789/"
    })

    const result = await database.prepare("select ? as value").bind("example").all()

    expect(result.results).toEqual([{ value: "example" }])
    expect(requests).toHaveLength(1)
    expect(String(requests[0].input)).toBe("http://127.0.0.1:8789/d1")
    expect(requests[0].init?.method).toBe("POST")
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      method: "all",
      params: ["example"],
      sql: "select ? as value"
    })
  })

  it("serializes proxy-prepared statements for batch requests", async () => {
    let request_body: unknown
    const fetch_impl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      request_body = JSON.parse(String(init?.body))
      return make_fetch_response({
        ok: true,
        result: [
          {
            success: true
          },
          {
            success: true
          }
        ]
      })
    }) as unknown as typeof fetch

    const database = make_d1_http_proxy_database({
      fetch_impl,
      proxy_url: "http://127.0.0.1:8789"
    })

    await database.batch([
      database.prepare("insert into events (id) values (?)").bind("a"),
      database.prepare("insert into events (id) values (?)").bind("b")
    ])

    expect(request_body).toEqual({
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
  })

  it("throws proxy errors", async () => {
    const fetch_impl = (async () =>
      make_fetch_response(
        {
          error: "database is unavailable",
          ok: false
        },
        503
      )) as unknown as typeof fetch

    const database = make_d1_http_proxy_database({
      fetch_impl,
      proxy_url: "http://127.0.0.1:8789"
    })

    await expect(database.prepare("select 1").bind().all()).rejects.toThrow(
      "database is unavailable"
    )
  })

  it("throws useful errors for non-JSON proxy responses", async () => {
    const fetch_impl = (async () =>
      make_text_response("upstream unavailable", 502)) as unknown as typeof fetch

    const database = make_d1_http_proxy_database({
      fetch_impl,
      proxy_url: "http://127.0.0.1:8789"
    })

    await expect(database.prepare("select 1").bind().all()).rejects.toThrow(
      "D1 proxy returned non-JSON response with status 502: upstream unavailable"
    )
  })
})
