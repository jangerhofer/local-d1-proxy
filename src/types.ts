export type D1ExecutionResult<T extends Record<string, unknown> = Record<string, unknown>> = {
  readonly error?: string
  readonly meta?: unknown
  readonly results?: T[]
  readonly success: boolean
}

export type D1PreparedStatementLike = {
  readonly all: <T extends Record<string, unknown>>() => Promise<D1ExecutionResult<T>>
  readonly bind: (...values: readonly unknown[]) => D1PreparedStatementLike
  readonly first: <T = unknown>(column_name?: string) => Promise<T | null>
  readonly raw: <T = unknown>(options?: unknown) => Promise<T>
  readonly run: <T extends Record<string, unknown>>() => Promise<D1ExecutionResult<T>>
}

export type D1DatabaseLike = {
  readonly batch: <T extends Record<string, unknown>>(
    statements: readonly D1PreparedStatementLike[]
  ) => Promise<D1ExecutionResult<T>[]>
  readonly prepare: (sql: string) => D1PreparedStatementLike
}

export type D1ProxyMethod = "all" | "first" | "raw" | "run"

export type D1ProxyStatement = {
  readonly params: readonly unknown[]
  readonly sql: string
}

export type D1ProxySingleRequest = {
  readonly column_name?: string
  readonly method: D1ProxyMethod
  readonly options?: unknown
  readonly params: readonly unknown[]
  readonly sql: string
}

export type D1ProxyBatchRequest = {
  readonly method: "batch"
  readonly statements: readonly D1ProxyStatement[]
}

export type D1ProxyRequest = D1ProxySingleRequest | D1ProxyBatchRequest

export type D1ProxyResponse =
  | {
      readonly ok: true
      readonly result: unknown
    }
  | {
      readonly error: string
      readonly ok: false
    }
