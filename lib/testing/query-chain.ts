// Test helper: a stand-in for a Supabase query builder. Every method returns
// the same object, awaiting it yields `result`, and `calls` records each
// method with its arguments so a test can assert which filters were applied.
export type ChainCall = [method: string, ...args: unknown[]]

export function queryChain<T>(result: T) {
  const calls: ChainCall[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (resolve: (v: T) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject)
        }
        return (...args: unknown[]) => {
          calls.push([String(prop), ...args])
          return q
        }
      },
    }
  )
  return { q, calls }
}
