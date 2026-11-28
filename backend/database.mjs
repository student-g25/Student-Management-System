import pg from "pg";

const schema = [
  'CREATE TABLE IF NOT EXISTS students (id_key text PRIMARY KEY, data jsonb NOT NULL, revision uuid NOT NULL DEFAULT gen_random_uuid(), created_order bigint GENERATED ALWAYS AS IDENTITY)',
  'CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, expires_at timestamptz NOT NULL)',
  'CREATE TABLE IF NOT EXISTS login_attempts (client_key text PRIMARY KEY, attempts integer NOT NULL, expires_at timestamptz NOT NULL)',
];

const idKey = (id) => id.toLowerCase();
const record = (row) => row ? { ...row.data, revision: row.revision } : null;

export class Database {
  #pool;

  constructor(connectionString) {
    this.#pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 8000, max: 8 });
    this.#pool.on("error", (error) => console.error("Idle PostgreSQL client error", error.code));
  }

  async #transaction(callback) {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async migrate() {
    await this.#transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1)", [6062401]);
      for (const statement of schema) await client.query(statement);
    });
  }

  async health() {
    await this.#pool.query("SELECT 1");
  }

  close() {
    return this.#pool.end();
  }

  async list() {
    const { rows } = await this.#pool.query("SELECT data, revision FROM students ORDER BY created_order DESC");
    return rows.map(record);
  }

  async create(student) {
    const { rows } = await this.#pool.query(
      "INSERT INTO students (id_key, data) VALUES ($1, $2) RETURNING data, revision",
      [idKey(student.id), student],
    );
    return record(rows[0]);
  }

  async update(previousId, revision, student) {
    const { rows } = await this.#pool.query(
      "UPDATE students SET id_key = $1, data = $2, revision = gen_random_uuid() WHERE id_key = $3 AND revision = $4 RETURNING data, revision",
      [idKey(student.id), student, idKey(previousId), revision],
    );
    return record(rows[0]);
  }

  async remove(id, revision) {
    const result = await this.#pool.query("DELETE FROM students WHERE id_key = $1 AND revision = $2", [idKey(id), revision]);
    return result.rowCount === 1;
  }

  async merge(students) {
    await this.#transaction(async (client) => {
      const ordered = [...students].sort((first, second) => idKey(first.id).localeCompare(idKey(second.id)));
      await client.query(
        "INSERT INTO students (id_key, data) SELECT input.id_key, input.data FROM jsonb_to_recordset($1) AS input(id_key text, data jsonb) " +
        "ON CONFLICT (id_key) DO UPDATE SET data = EXCLUDED.data, revision = gen_random_uuid()",
        [JSON.stringify(ordered.map((student) => ({ id_key: idKey(student.id), data: student })))],
      );
    });
  }

  async countLoginAttempt(clientKey) {
    const { rows } = await this.#pool.query(
      "INSERT INTO login_attempts VALUES ($1, 1, now() + interval '15 minutes') " +
      "ON CONFLICT (client_key) DO UPDATE SET " +
      "attempts = CASE WHEN login_attempts.expires_at <= now() THEN 1 ELSE LEAST(login_attempts.attempts + 1, 9) END, " +
      "expires_at = CASE WHEN login_attempts.expires_at <= now() THEN now() + interval '15 minutes' ELSE login_attempts.expires_at END " +
      "RETURNING attempts",
      [clientKey],
    );
    return rows[0].attempts;
  }

  async clearLoginAttempts(clientKey) {
    await this.#pool.query("DELETE FROM login_attempts WHERE client_key = $1", [clientKey]);
  }

  async createSession(tokenHash, expiresAt) {
    await this.#pool.query("INSERT INTO sessions VALUES ($1, $2)", [tokenHash, expiresAt]);
  }

  async hasSession(tokenHash) {
    const result = await this.#pool.query("SELECT 1 FROM sessions WHERE token_hash = $1 AND expires_at > now()", [tokenHash]);
    return result.rowCount === 1;
  }

  async removeSession(tokenHash) {
    await this.#pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
  }

  async cleanExpired() {
    await this.#pool.query("DELETE FROM sessions WHERE expires_at <= now()");
    await this.#pool.query("DELETE FROM login_attempts WHERE expires_at <= now()");
  }
}
