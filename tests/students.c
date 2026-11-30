#include "../backend/students.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static json_t *fixture(const char *id) {
    return json_pack("{s:s,s:s,s:s,s:i}", "id", id, "name", "Āda ABABABAC",
                     "department", "Computer Science", "semester", 3);
}

int main(void) {
    json_t *records = json_array();
    json_t *backup = json_pack("{s:i,s:o}", "version", 1, "students", records);
    char error[ERROR_SIZE] = "";
    int status = 400;
    json_t *rows = prepare_import(backup, error, &status);
    assert(rows && json_array_size(rows) == 0);
    json_decref(rows);
    const char *ids[] = {"Z9", "İ-1", "a", "C", "B"};
    for (size_t i = 0; i < sizeof ids / sizeof ids[0]; ++i)
        json_array_append_new(records, fixture(ids[i]));
    rows = prepare_import(backup, error, &status);
    assert(rows && json_array_size(rows) == 5);
    for (size_t i = 1; i < 5; ++i) {
        const char *prev = json_string_value(json_object_get(json_array_get(rows, i-1), "id_key"));
        const char *key = json_string_value(json_object_get(json_array_get(rows, i), "id_key"));
        assert(strcmp(prev, key) < 0);
    }
    json_decref(rows);
    json_array_append_new(records, fixture("i\xCC\x87-1"));
    assert(!prepare_import(backup, error, &status));
    assert(strstr(error, "duplicate"));
    json_t *student = json_array_get(records, 0);
    const struct { const char *query; bool found; } cases[] = {
        {"ababac", true}, {"  āda  ", true}, {"Z9", true}, {"ABABAD", false},
        {"Computer Science", false}, {"", true}
    };
    for (size_t i = 0; i < sizeof cases / sizeof cases[0]; ++i) {
        Search search;
        assert(search_init(&search, cases[i].query));
        assert(search_matches(&search, student) == cases[i].found);
        search_free(&search);
    }
    json_decref(backup);
    puts("C search and backup algorithm tests passed.");
    return 0;
}
