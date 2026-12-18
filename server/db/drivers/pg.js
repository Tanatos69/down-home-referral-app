// The production driver: node-postgres against Supabase's pooled connection string (DATABASE_URL).
// A driver is { queryOnce, begin, query, exec, end, close }; see server/db/index.js for how they are used.
import { attachDatabasePool } from '@vercel/functions'
import pg from 'pg'

// Counts and sums come back from Postgres as int8 / numeric, which node-postgres turns into strings.
// Every number the game stores is far below 2^53, so plain numbers are right.
pg.types.setTypeParser(20, Number)
pg.types.setTypeParser(1700, Number)

export function openPg(connectionString) {
  const { hostname } = new URL(connectionString)
  const local = hostname === 'localhost' || hostname === '127.0.0.1'
  const pool = new pg.Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 5000, // a paused or unreachable database fails in 5 seconds instead of hanging
    // Supabase's pooler uses a certificate our machine has no root for, so the connection is
    // encrypted but the host is not verified.
    ssl: local ? false : { rejectUnauthorized: false },
  })
  pool.on('error', (error) => console.error('[db] an idle connection failed:', error.message))
  if (process.env.VERCEL) attachDatabasePool(pool)

  const norm = (result) => ({ rows: result.rows, rowCount: result.rowCount ?? 0 })

  return {
    queryOnce: async (sql, params) => norm(await pool.query(sql, params)),
    query: async (client, sql, params) => norm(await client.query(sql, params)),
    exec: async (client, sql) => void (await (client ?? pool).query(sql)),
    async begin() {
      const client = await pool.connect()
      try {
        await client.query('begin')
      } catch (error) {
        client.release(error)
        throw error
      }
      return client
    },
    // `statement` is 'commit' or 'rollback'. The connection goes back to the pool either way.
    async end(client, statement) {
      try {
        await client.query(statement)
      } catch (error) {
        client.release(error) // a connection that failed here is not reused
        throw error
      }
      client.release()
    },
    close: () => pool.end(),
  }
}
