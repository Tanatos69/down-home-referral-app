// The local driver: PGlite, Postgres compiled to WebAssembly, in memory ('memory://') or saved in a
// folder. It has one connection, so a transaction owns it: queries made outside the transaction wait
// until it ends (a small queue below). Real Postgres lets them run alongside; the code must not
// depend on either.
export async function openPglite(dataDir) {
  const { PGlite, types } = await import('@electric-sql/pglite')
  const db = await PGlite.create(dataDir, { parsers: { [types.INT8]: Number, [types.NUMERIC]: Number } })

  let tail = Promise.resolve()
  // Resolves, when it is this caller's turn, with the function that hands the turn on.
  function acquire() {
    let release
    const mine = new Promise((resolve) => (release = resolve))
    const turn = tail
    tail = turn.then(() => mine)
    return turn.then(() => release)
  }
  async function alone(work) {
    const release = await acquire()
    try {
      return await work()
    } finally {
      release()
    }
  }

  const norm = (result) => ({ rows: result.rows, rowCount: result.affectedRows ?? 0 })

  return {
    queryOnce: (sql, params) => alone(async () => norm(await db.query(sql, params))),
    query: async (conn, sql, params) => norm(await db.query(sql, params)),
    exec: (conn, sql) => (conn ? db.exec(sql).then(() => {}) : alone(() => db.exec(sql).then(() => {}))),
    async begin() {
      const release = await acquire()
      try {
        await db.exec('begin')
      } catch (error) {
        release()
        throw error
      }
      return { release }
    },
    async end(conn, statement) {
      try {
        await db.exec(statement)
      } finally {
        conn.release()
      }
    },
    close: () => db.close(),
  }
}
