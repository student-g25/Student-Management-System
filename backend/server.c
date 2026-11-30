#include "database.h"

#include <arpa/inet.h>
#include <ctype.h>
#include <event2/buffer.h>
#include <event2/event.h>
#include <event2/http.h>
#include <event2/keyvalq_struct.h>
#include <fcntl.h>
#include <openssl/crypto.h>
#include <openssl/rand.h>
#include <openssl/sha.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct {
    Database db;
    const char *admin, *proxy, *cookie;
    bool production;
} App;

typedef struct evhttp_request Request;

static const char *header(Request *req, const char *name) {
    return evhttp_find_header(evhttp_request_get_input_headers(req), name);
}

static void set_header(Request *req, const char *name, const char *value) {
    evhttp_add_header(evhttp_request_get_output_headers(req), name, value);
}

/* reply takes ownership of the JSON value. */
static void reply(Request *req, int status, json_t *body) {
    if (!body) { evhttp_send_reply(req, status, NULL, NULL); return; }
    char *json = json_dumps(body, JSON_COMPACT);
    struct evbuffer *buffer = evbuffer_new();
    if (!json || !buffer) abort();
    evbuffer_add(buffer, json, strlen(json));
    set_header(req, "Content-Type", "application/json; charset=utf-8");
    evhttp_send_reply(req, status, NULL, buffer);
    evbuffer_free(buffer);
    free(json);
    json_decref(body);
}

static void fail(Request *req, int status, const char *message) {
    reply(req, status, json_pack("{s:s}", "error", message));
}

static void db_error(Request *req, App *app) {
    fail(req, app->db.status, app->db.error);
}

static void hex(const unsigned char *bytes, size_t count, char *out) {
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < count; ++i) {
        out[i*2] = digits[bytes[i] >> 4];
        out[i*2 + 1] = digits[bytes[i] & 15];
    }
    out[2*count] = '\0';
}

static void hash_hex(const char *value, char out[65]) {
    unsigned char digest[SHA256_DIGEST_LENGTH];
    SHA256((const unsigned char *)value, strlen(value), digest);
    hex(digest, sizeof digest, out);
}

static bool same_secret(const char *a, const char *b) {
    char first[65], second[65];
    if (!a || !b) return false;
    hash_hex(a, first);
    hash_hex(b, second);
    return CRYPTO_memcmp(first, second, 64) == 0;
}

static const char *session_hash(Request *req, App *app, char out[65]) {
    const char *p = header(req, "Cookie");
    size_t name = strlen(app->cookie);
    while (p && *p) {
        while (*p == ' ' || *p == '\t') ++p;
        size_t length = strcspn(p, ";");
        if (length == name + 65 && !strncmp(p, app->cookie, name) && p[name] == '=') {
            char token[65];
            memcpy(token, p + name + 1, 64);
            token[64] = '\0';
            if (strspn(token, "0123456789abcdef") == 64) {
                hash_hex(token, out);
                return out;
            }
        }
        p += length;
        if (*p == ';') ++p;
    }
    return NULL;
}

static void set_cookie(Request *req, App *app, const char *token, int seconds) {
    char cookie[256];
    snprintf(cookie, sizeof cookie, "%s=%s; Max-Age=%d; Path=/; HttpOnly; SameSite=Strict%s",
             app->cookie, token, seconds, app->production ? "; Secure" : "");
    set_header(req, "Set-Cookie", cookie);
}

static json_t *read_body(Request *req, size_t limit) {
    struct evbuffer *body = evhttp_request_get_input_buffer(req);
    size_t length = evbuffer_get_length(body);
    if (length > limit) { fail(req, 413, "The request is too large."); return NULL; }
    const unsigned char *data = evbuffer_pullup(body, -1);
    json_t *root = data ? json_loadb((const char *)data, length, 0, NULL) : NULL;
    if (!root) fail(req, 400, "Send valid JSON.");
    return root;
}

static void login(Request *req, App *app, const char *previous) {
    json_t *body = read_body(req, 8192);
    if (!body) return;
    const char *password = json_string_value(json_object_get(body, "password"));
    if (!password || text_units(password) > 1024) {
        fail(req, 400, "Enter your administrator password.");
        goto done;
    }
    char *peer = NULL;
    ev_uint16_t port;
    evhttp_connection_get_peer(evhttp_request_get_connection(req), &peer, &port);
    const char *forwarded = app->production ? header(req, "x-campusdesk-client") : NULL;
    struct in6_addr address;
    bool valid = forwarded && (inet_pton(AF_INET, forwarded, &address) == 1 ||
                               inet_pton(AF_INET6, forwarded, &address) == 1);
    char client[65];
    hash_hex(valid ? forwarded : peer, client);
    int tries = db_login_attempt(&app->db, client);
    if (tries < 0) db_error(req, app);
    else if (tries > 8) {
        set_header(req, "Retry-After", "900");
        fail(req, 429, "Too many attempts. Try again in 15 minutes.");
    } else if (!same_secret(password, app->admin)) {
        fail(req, 401, "The administrator password is incorrect.");
    } else {
        unsigned char bytes[32];
        char token[65], hash[65];
        if (RAND_bytes(bytes, sizeof bytes) != 1) {
            fail(req, 500, "Could not create a session.");
            goto done;
        }
        hex(bytes, sizeof bytes, token);
        hash_hex(token, hash);
        if (!db_issue_session(&app->db, client, previous, hash)) db_error(req, app);
        else {
            set_cookie(req, app, token, 43200);
            reply(req, 200, json_pack("{s:b}", "authenticated", 1));
        }
    }
done:
    json_decref(body);
}

static bool revision_ok(const char *s) {
    if (!s || strlen(s) != 36) return false;
    for (size_t i = 0; i < 36; ++i) {
        bool dash = i == 8 || i == 13 || i == 18 || i == 23;
        if (dash ? s[i] != '-' : !isxdigit((unsigned char)s[i])) return false;
    }
    return true;
}

static bool identifier_ok(Request *req, const char *id, const char *revision) {
    int length = id ? text_units(id) : 0;
    if (length > 0 && length <= 40 && revision_ok(revision)) return true;
    fail(req, 400, "Student ID and record revision are required.");
    return false;
}

static void students_route(Request *req, App *app, const struct evkeyvalq *params) {
    enum evhttp_cmd_type method = evhttp_request_get_command(req);
    if (method == EVHTTP_REQ_GET) {
        json_t *students = db_list(&app->db, NULL);
        if (students) reply(req, 200, json_pack("{s:o}", "students", students));
        else db_error(req, app);
        return;
    }
    if (method == EVHTTP_REQ_DELETE) {
        const char *id = evhttp_find_header(params, "id"), *revision = evhttp_find_header(params, "revision");
        if (!identifier_ok(req, id, revision)) return;
        char *key = id_key(id);
        if (db_remove(&app->db, key, revision)) reply(req, 204, NULL);
        else db_error(req, app);
        free(key);
        return;
    }
    if (method != EVHTTP_REQ_POST && method != EVHTTP_REQ_PATCH) { fail(req, 405, "Method not allowed."); return; }
    json_t *body = read_body(req, 8192);
    if (!body) return;
    char error[ERROR_SIZE] = "";
    Student student = {0};
    if (!student_read(json_object_get(body, "student"), &student, error)) fail(req, 400, error);
    else {
        const char *id = json_string_value(json_object_get(body, "id"));
        const char *revision = json_string_value(json_object_get(body, "revision"));
        if (method == EVHTTP_REQ_POST || identifier_ok(req, id, revision)) {
            char *key = method == EVHTTP_REQ_PATCH ? id_key(id) : NULL;
            json_t *saved = db_save(&app->db, &student, key, revision);
            free(key);
            if (saved) reply(req, method == EVHTTP_REQ_POST ? 201 : 200, json_pack("{s:o}", "student", saved));
            else db_error(req, app);
        }
        student_free(&student);
    }
    json_decref(body);
}

static void search_route(Request *req, App *app) {
    json_t *body = read_body(req, 8192);
    if (!body) return;
    const char *text = json_string_value(json_object_get(body, "query"));
    Search search = {0};
    if (!text || !search_init(&search, text)) fail(req, 400, "Enter search text.");
    else {
        json_t *ids = db_list(&app->db, &search);
        search_free(&search);
        if (ids) reply(req, 200, json_pack("{s:o}", "ids", ids));
        else db_error(req, app);
    }
    json_decref(body);
}

static void import_route(Request *req, App *app) {
    json_t *body = read_body(req, 4 * 1024 * 1024);
    if (!body) return;
    char error[ERROR_SIZE] = "";
    int status = 400;
    json_t *rows = prepare_import(body, error, &status);
    if (!rows) fail(req, status, error);
    else if (!db_import(&app->db, rows)) db_error(req, app);
    else reply(req, 200, json_pack("{s:i}", "imported", (int)json_array_size(rows)));
    json_decref(rows);
    json_decref(body);
}

static void health(Request *req, App *app) {
    if (db_health(&app->db)) reply(req, 200, json_pack("{s:s,s:s}", "status", "ok", "backend", "C"));
    else fail(req, 503, "Database unavailable.");
}

static bool check_request(Request *req, App *app) {
    if (app->production && !same_secret(header(req, "x-campusdesk-proxy"), app->proxy)) {
        fail(req, 403, "Access denied.");
        return false;
    }
    const char *origin = header(req, "Origin"), *host = header(req, "Host");
    if (!app->production && origin && (!host || strncmp(origin, "http://", 7) || strcmp(origin + 7, host))) {
        fail(req, 403, "Origin is not allowed.");
        return false;
    }
    enum evhttp_cmd_type method = evhttp_request_get_command(req);
    if (method == EVHTTP_REQ_POST || method == EVHTTP_REQ_PATCH) {
        const char *type = header(req, "Content-Type");
        if (!type || strncasecmp(type, "application/json", 16) || (type[16] && type[16] != ';')) {
            fail(req, 415, "Send application/json.");
            return false;
        }
    }
    return true;
}

static void static_file(Request *req, const char *path) {
    const char *name = !strcmp(path, "/") ? "index.html" : path + 1;
    if (*path != '/' || !*name || *name == '.' || strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.") != strlen(name)) {
        fail(req, 404, "File not found."); return;
    }
    static const struct { const char *ext, *type; } types[] = {
        {".html", "text/html; charset=utf-8"}, {".css", "text/css"}, {".mjs", "text/javascript"},
        {".woff2", "font/woff2"}, {".webp", "image/webp"}, {".png", "image/png"}, {".txt", "text/plain"}
    };
    const char *extension = strrchr(name, '.'), *type = NULL;
    for (size_t i = 0; extension && i < sizeof types / sizeof types[0]; ++i)
        if (!strcmp(extension, types[i].ext)) type = types[i].type;
    char file[300];
    if (!type || snprintf(file, sizeof file, "frontend/public/%s", name) >= (int)sizeof file) {
        fail(req, 404, "File not found."); return;
    }
    int fd = open(file, O_RDONLY);
    struct stat info;
    if (fd < 0 || fstat(fd, &info) || !S_ISREG(info.st_mode)) {
        if (fd >= 0) close(fd);
        fail(req, 404, "File not found."); return;
    }
    struct evbuffer *buf = evbuffer_new();
    if (!buf) abort();
    if (evbuffer_add_file(buf, fd, 0, info.st_size)) {
        close(fd); evbuffer_free(buf); fail(req, 500, "File unavailable."); return;
    }
    set_header(req, "Content-Type", type);
    evhttp_send_reply(req, 200, NULL, buf);
    evbuffer_free(buf);
}

static void dispatch(Request *req, void *context) {
    App *app = context;
    app->db.status = 500;
    app->db.error = "The server could not complete this request.";
    const struct evhttp_uri *uri = evhttp_request_get_evhttp_uri(req);
    const char *path = uri ? evhttp_uri_get_path(uri) : NULL;
    if (!path || !*path) path = "/";
    enum evhttp_cmd_type method = evhttp_request_get_command(req);
    set_header(req, "X-Content-Type-Options", "nosniff");
    if (!strcmp(path, "/healthz") && method == EVHTTP_REQ_GET) { health(req, app); return; }
    if (strncmp(path, "/api/", 5)) {
        if (!app->production && method == EVHTTP_REQ_GET) static_file(req, path);
        else fail(req, 404, "Endpoint not found.");
        return;
    }
    set_header(req, "Cache-Control", "no-store");
    if (!check_request(req, app)) return;
    if (!strcmp(path, "/api/health") && method == EVHTTP_REQ_GET) { health(req, app); return; }
    char hash[65];
    const char *token = session_hash(req, app, hash);
    bool session_route = !strcmp(path, "/api/session");
    if (session_route && method == EVHTTP_REQ_POST) { login(req, app, token); return; }
    if (session_route && method == EVHTTP_REQ_DELETE) {
        if (!db_logout(&app->db, token)) db_error(req, app);
        else { set_cookie(req, app, "", 0); reply(req, 204, NULL); }
        return;
    }
    bool authenticated;
    if (!db_authenticated(&app->db, token, &authenticated)) { db_error(req, app); return; }
    if (session_route && method == EVHTTP_REQ_GET) {
        reply(req, 200, json_pack("{s:b}", "authenticated", authenticated)); return;
    }
    if (!authenticated) { fail(req, 401, "Sign in to manage students."); return; }
    if (!strcmp(path, "/api/students")) {
        struct evkeyvalq params = {0};
        params.tqh_last = &params.tqh_first;
        const char *query = evhttp_uri_get_query(uri);
        if (query && evhttp_parse_query_str(query, &params) < 0) fail(req, 400, "Invalid query.");
        else students_route(req, app, &params);
        evhttp_clear_headers(&params);
    } else if (!strcmp(path, "/api/search") && method == EVHTTP_REQ_POST) search_route(req, app);
    else if (!strcmp(path, "/api/import") && method == EVHTTP_REQ_POST) import_route(req, app);
    else fail(req, 404, "Endpoint not found.");
}

static void clean_expired(evutil_socket_t fd, short event, void *ctx) {
    (void)fd; (void)event;
    db_cleanup(ctx);
}

static void stop(evutil_socket_t fd, short event, void *ctx) {
    (void)fd; (void)event;
    event_base_loopexit(ctx, NULL);
}

int main(void) {
    App app = {0};
    json_set_alloc_funcs(allocate, free);
    app.production = getenv("NODE_ENV") && !strcmp(getenv("NODE_ENV"), "production");
    app.admin = getenv("ADMIN_PASSWORD");
    app.proxy = getenv("CAMPUSDESK_PROXY_SECRET");
    app.db.url = getenv("DATABASE_URL");
    app.cookie = app.production ? "__Host-campusdesk" : "campusdesk";
    if (!app.db.url || !*app.db.url || !app.admin || text_units(app.admin) < 16 ||
        (app.production && (!app.proxy || text_units(app.proxy) < 32))) {
        fputs("Check DATABASE_URL, ADMIN_PASSWORD and the production proxy secret.\n", stderr);
        return 1;
    }
    const char *port_text = getenv("PORT");
    char *end;
    long port = strtol(port_text ? port_text : "3000", &end, 10);
    if (*end || port < 1 || port > 65535) { fputs("Invalid PORT.\n", stderr); return 1; }
    signal(SIGPIPE, SIG_IGN);
    if (!db_init(&app.db) || !db_cleanup(&app.db)) {
        fputs("Cannot initialise the student database.\n", stderr);
        PQfinish(app.db.connection); return 1;
    }
    struct event_base *base = event_base_new();
    struct evhttp *http = base ? evhttp_new(base) : NULL;
    if (!http) return 1;
    evhttp_set_allowed_methods(http, EVHTTP_REQ_GET | EVHTTP_REQ_POST | EVHTTP_REQ_PATCH | EVHTTP_REQ_DELETE);
    evhttp_set_max_headers_size(http, 16384);
    evhttp_set_max_body_size(http, 4 * 1024 * 1024);
    evhttp_set_timeout(http, 30);
    evhttp_set_gencb(http, dispatch, &app);
    if (evhttp_bind_socket(http, app.production ? "0.0.0.0" : "127.0.0.1", (unsigned short)port)) {
        fputs("Cannot bind to the configured port.\n", stderr); return 1;
    }
    struct event *term = evsignal_new(base, SIGTERM, stop, base);
    struct event *intr = evsignal_new(base, SIGINT, stop, base);
    struct event *cleanup = event_new(base, -1, EV_PERSIST, clean_expired, &app.db);
    struct timeval hour = {3600, 0};
    if (!term || !intr || !cleanup || event_add(term, NULL) || event_add(intr, NULL) || event_add(cleanup, &hour)) return 1;
    printf("CampusDesk C API listening on port %ld\n", port);
    fflush(stdout);
    event_base_dispatch(base);
    event_free(cleanup); event_free(intr); event_free(term);
    evhttp_free(http); event_base_free(base); PQfinish(app.db.connection);
    return 0;
}
