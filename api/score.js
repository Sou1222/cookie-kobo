import { neon } from '@neondatabase/serverless';

// Vercel の Neon 連携を入れると DATABASE_URL が自動で設定される
const sql = neon(process.env.DATABASE_URL);

let ready = false;
async function init() {
  if (ready) return;
  await sql`CREATE TABLE IF NOT EXISTS scores (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    score      DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
  await sql`CREATE INDEX IF NOT EXISTS scores_score_idx ON scores (score DESC)`;
  ready = true;
}

const ID_RE = /^[a-zA-Z0-9-]{8,64}$/;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await init();

    if (req.method === 'GET') {
      const top = await sql`SELECT name, score FROM scores ORDER BY score DESC LIMIT 20`;
      let me = null;
      const id = String(req.query.id || '');
      if (ID_RE.test(id)) {
        const row = await sql`SELECT score FROM scores WHERE id = ${id}`;
        if (row.length) {
          const [{ rank }] = await sql`SELECT COUNT(*)::int + 1 AS rank FROM scores WHERE score > ${row[0].score}`;
          me = { rank, score: row[0].score };
        }
      }
      return res.status(200).json({ top, me });
    }

    if (req.method === 'POST') {
      const { id, name, score } = req.body || {};
      const nm = String(name || '').trim().slice(0, 12);
      const sc = Number(score);
      if (!ID_RE.test(String(id)) || !nm || !Number.isFinite(sc) || sc < 0 || sc > 1e40) {
        return res.status(400).json({ error: 'bad request' });
      }

      // ズル防止（簡易）：前回からの経過時間でありえる増え方を上限にして、それ以上は切り捨てる
      const prev = await sql`SELECT score, EXTRACT(EPOCH FROM now() - updated_at) AS sec FROM scores WHERE id = ${id}`;
      let limit = 1e6;
      if (prev.length) {
        const p = prev[0].score, sec = Math.max(Number(prev[0].sec), 1);
        limit = p + (1e5 + p * 0.1) * sec;
      }
      const capped = Math.min(sc, limit);

      // リセットしても最高記録は残す
      await sql`INSERT INTO scores (id, name, score) VALUES (${id}, ${nm}, ${capped})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
          score = GREATEST(scores.score, EXCLUDED.score), updated_at = now()`;
      return res.status(200).json({ ok: true });
    }

    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'method not allowed' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'server error' });
  }
}
