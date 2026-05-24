import { describe, expect, it } from "bun:test"

import { parse_port } from "../src/cli"
import { parse_positive_integer_option } from "../src/option-parsing"

describe("numeric option parsing", () => {
  it("rejects malformed port values", () => {
    expect(parse_port(undefined)).toBe(8789)
    expect(parse_port("8789")).toBe(8789)
    expect(() => parse_port("8789abc")).toThrow(
      'Expected --port to be an integer, received "8789abc".'
    )
    expect(() => parse_port("0")).toThrow(
      'Expected --port to be an integer from 1 to 65535, received "0".'
    )
    expect(() => parse_port("65536")).toThrow(
      'Expected --port to be an integer from 1 to 65535, received "65536".'
    )
  })

  it("rejects malformed positive integer options", () => {
    expect(parse_positive_integer_option({ fallback: 10, key: "batch-size", raw: undefined })).toBe(
      10
    )
    expect(parse_positive_integer_option({ fallback: 10, key: "batch-size", raw: "25" })).toBe(25)
    expect(() =>
      parse_positive_integer_option({ fallback: 10, key: "batch-size", raw: "25ms" })
    ).toThrow('Expected --batch-size to be an integer, received "25ms".')
    expect(() =>
      parse_positive_integer_option({ fallback: 10, key: "batch-size", raw: "0" })
    ).toThrow('Expected --batch-size to be a positive integer, received "0".')
  })
})
