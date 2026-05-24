const integer_pattern = /^-?\d+$/

export type IntegerOptionInput = {
  readonly fallback: number
  readonly key: string
  readonly raw: string | undefined
}

export function parse_strict_integer_option(input: IntegerOptionInput) {
  const text = input.raw ?? String(input.fallback)

  // Number.parseInt accepts partial values such as "8789abc"; CLI automation
  // should fail on those instead of silently running with the parsed prefix.
  if (!integer_pattern.test(text)) {
    throw new Error(`Expected --${input.key} to be an integer, received "${input.raw}".`)
  }

  const value = Number(text)

  if (!Number.isSafeInteger(value)) {
    throw new Error(`Expected --${input.key} to be a safe integer, received "${input.raw}".`)
  }

  return value
}

export function parse_positive_integer_option(input: IntegerOptionInput) {
  const value = parse_strict_integer_option(input)

  if (value < 1) {
    throw new Error(`Expected --${input.key} to be a positive integer, received "${input.raw}".`)
  }

  return value
}

export function parse_integer_range_option(
  input: IntegerOptionInput & {
    readonly max: number
    readonly min: number
  }
) {
  const value = parse_strict_integer_option(input)

  if (value < input.min || value > input.max) {
    throw new Error(
      `Expected --${input.key} to be an integer from ${input.min} to ${input.max}, received "${input.raw}".`
    )
  }

  return value
}
