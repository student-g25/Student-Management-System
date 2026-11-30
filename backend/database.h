#ifndef CAMPUSDESK_DATABASE_H
#define CAMPUSDESK_DATABASE_H

#include "students.h"
#include <libpq-fe.h>

typedef struct {
    PGconn *connection;
    const char *url;
    int status;
    const char *error;
} Database;

bool db_init(Database *db);
bool db_cleanup(Database *db);
bool db_health(Database *db);
bool db_authenticated(Database *db, const char *hash, bool *authenticated);
int db_login_attempt(Database *db, const char *client);
bool db_issue_session(Database *db, const char *client, const char *old_hash, const char *new_hash);
bool db_logout(Database *db, const char *hash);
json_t *db_list(Database *db, const Search *search);
json_t *db_save(Database *db, const Student *student, const char *previous_key, const char *revision);
bool db_remove(Database *db, const char *key, const char *revision);
bool db_import(Database *db, const json_t *rows);

#endif
