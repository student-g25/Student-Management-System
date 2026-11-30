#include "database.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* All callbacks run on the libevent thread, which owns this connection.
   Reconnect before a new statement. Never replay a write with unknown outcome. */
static PGresult *query(Database *db, const char *sql, int count, const char *const values[]) {
    if (!db->connection || PQstatus(db->connection) != CONNECTION_OK) {
        PQfinish(db->connection);
        const char *keys[] = {"connect_timeout", "options", "dbname", NULL};
        const char *params[] = {"5", "-c statement_timeout=10000", db->url, NULL};
        db->connection = PQconnectdbParams(keys, params, 1);
        if (PQstatus(db->connection) != CONNECTION_OK) {
            db->status = 503;
            db->error = "Database unavailable.";
            return NULL;
        }
        if (PQsetClientEncoding(db->connection, "UTF8") != 0) return NULL;
    }
    PGresult *r = count ? PQexecParams(db->connection, sql, count, NULL, values, NULL, NULL, 0)
                        : PQexec(db->connection, sql);
    ExecStatusType status = PQresultStatus(r);
    if (status == PGRES_TUPLES_OK || status == PGRES_COMMAND_OK) return r;
    const char *code = PQresultErrorField(r, PG_DIAG_SQLSTATE);
    if (code && !strcmp(code, "23505")) {
        db->status = 409;
        db->error = "A student with this ID already exists.";
    } else {
        db->status = 503;
        db->error = "The database could not complete this request.";
        fprintf(stderr, "PostgreSQL request failed (%s)\n", code ? code : "connection");
    }
    PQclear(r);
    return NULL;
}

static bool command(Database *db, const char *sql, int count, const char *const values[]) {
    PGresult *r = query(db, sql, count, values);
    if (!r) return false;
    PQclear(r);
    return true;
}

bool db_init(Database *db) {
    return command(db,
        "BEGIN; SELECT pg_advisory_xact_lock(6062401);"
        "CREATE TABLE IF NOT EXISTS students (id_key text PRIMARY KEY, data jsonb NOT NULL, "
        "revision uuid NOT NULL DEFAULT gen_random_uuid(), created_order bigint GENERATED ALWAYS AS IDENTITY);"
        "CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, expires_at timestamptz NOT NULL);"
        "CREATE TABLE IF NOT EXISTS login_attempts (client_key text PRIMARY KEY, attempts integer NOT NULL, "
        "expires_at timestamptz NOT NULL); COMMIT", 0, NULL);
}

bool db_cleanup(Database *db) {
    return command(db, "DELETE FROM sessions WHERE expires_at <= now();"
                       "DELETE FROM login_attempts WHERE expires_at <= now()", 0, NULL);
}

bool db_health(Database *db) {
    return command(db, "SELECT 1", 0, NULL);
}

bool db_authenticated(Database *db, const char *hash, bool *authenticated) {
    *authenticated = false;
    if (!hash) return true;
    PGresult *r = query(db, "SELECT 1 FROM sessions WHERE token_hash=$1 AND expires_at > now()",
                        1, &hash);
    if (!r) return false;
    *authenticated = PQntuples(r) == 1;
    PQclear(r);
    return true;
}

int db_login_attempt(Database *db, const char *client) {
    PGresult *r = query(db,
        "INSERT INTO login_attempts VALUES ($1,1,now()+interval '15 minutes') "
        "ON CONFLICT (client_key) DO UPDATE SET attempts=CASE WHEN login_attempts.expires_at <= now() "
        "THEN 1 ELSE LEAST(login_attempts.attempts+1,9) END, expires_at=CASE WHEN login_attempts.expires_at "
        "<= now() THEN now()+interval '15 minutes' ELSE login_attempts.expires_at END RETURNING attempts", 1, &client);
    if (!r) return -1;
    int attempts = atoi(PQgetvalue(r, 0, 0));
    PQclear(r);
    return attempts;
}

bool db_issue_session(Database *db, const char *client, const char *old_hash, const char *new_hash) {
    const char *values[] = {client, old_hash, new_hash};
    return command(db, "WITH reset AS (DELETE FROM login_attempts WHERE client_key=$1), "
        "revoked AS (DELETE FROM sessions WHERE token_hash=$2) "
        "INSERT INTO sessions VALUES ($3, now()+interval '12 hours')", 3, values);
}

bool db_logout(Database *db, const char *hash) {
    return !hash || command(db, "DELETE FROM sessions WHERE token_hash=$1", 1, &hash);
}

static json_t *record(PGresult *r, int row) {
    json_t *data = json_loads(PQgetvalue(r, row, 0), 0, NULL);
    if (!json_is_object(data)) { json_decref(data); return NULL; }
    json_object_set_new(data, "revision", json_string(PQgetvalue(r, row, 1)));
    return data;
}

json_t *db_list(Database *db, const Search *search) {
    PGresult *r = query(db, "SELECT data,revision FROM students ORDER BY created_order DESC", 0, NULL);
    if (!r) return NULL;
    json_t *list = json_array();
    for (int i = 0; i < PQntuples(r); ++i) {
        json_t *row = record(r, i);
        if (!row) { json_decref(list); list = NULL; break; }
        if (!search) json_array_append(list, row);
        else if (search_matches(search, row)) json_array_append(list, json_object_get(row, "id"));
        json_decref(row);
    }
    PQclear(r);
    return list;
}

static void conflict(Database *db) {
    db->status = 409;
    db->error = "This record changed. Refresh the directory and try again.";
}

json_t *db_save(Database *db, const Student *student, const char *previous_key, const char *revision) {
    char *data = json_dumps(student->data, JSON_COMPACT);
    const char *values[] = {student->key, data, previous_key, revision};
    const char *sql = previous_key
        ? "UPDATE students SET id_key=$1,data=$2,revision=gen_random_uuid() "
          "WHERE id_key=$3 AND revision=$4 RETURNING data,revision"
        : "INSERT INTO students (id_key,data) VALUES ($1,$2) RETURNING data,revision";
    PGresult *r = query(db, sql, previous_key ? 4 : 2, values);
    free(data);
    if (!r) return NULL;
    json_t *saved = NULL;
    if (PQntuples(r)) saved = record(r, 0);
    else conflict(db);
    PQclear(r);
    return saved;
}

bool db_remove(Database *db, const char *key, const char *revision) {
    const char *values[] = {key, revision};
    PGresult *r = query(db, "DELETE FROM students WHERE id_key=$1 AND revision=$2", 2, values);
    if (!r) return false;
    bool deleted = !strcmp(PQcmdTuples(r), "1");
    if (!deleted) conflict(db);
    PQclear(r);
    return deleted;
}

bool db_import(Database *db, const json_t *rows) {
    char *data = json_dumps(rows, JSON_COMPACT);
    const char *values[] = {data};
    /* One statement commits the entire validated file or none of it. */
    bool saved = command(db, "INSERT INTO students (id_key,data) SELECT item->>'id_key', item->'data' "
        "FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS items(item,position) ORDER BY position "
        "ON CONFLICT (id_key) DO UPDATE SET data=EXCLUDED.data,revision=gen_random_uuid()", 1, values);
    free(data);
    return saved;
}
