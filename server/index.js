import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

// The database is a single file, created next to this script on first run
const db = new DatabaseSync(fileURLToPath(new URL('./data.db', import.meta.url)))

const app = express()

app.get('/api/health', (req, res) => {
  const row = db.prepare('select sqlite_version() as version').get()
  res.json({ server: 'ok', database: 'ok', sqlite: row.version })
})

app.listen(3001, () => console.log('Server running at http://localhost:3001/api/health'))
