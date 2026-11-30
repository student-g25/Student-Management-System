#include "students.h"

#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unicode/uchar.h>
#include <unicode/ucasemap.h>
#include <unicode/utf8.h>

void *allocate(size_t size) {
    void *ptr = malloc(size ? size : 1);
    if (!ptr) abort();
    return ptr;
}

int text_units(const char *text) {
    int32_t size = (int32_t)strlen(text), pos = 0;
    int units = 0;
    while (pos < size) {
        UChar32 ch;
        U8_NEXT((const uint8_t *)text, pos, size, ch);
        if (ch < 0) return -1;
        units += U16_LENGTH(ch);
    }
    return units;
}

static bool space(UChar32 ch) {
    return (u_isUWhiteSpace(ch) && ch != 0x85) || ch == 0xfeff;
}

static char *trim(const char *text) {
    int32_t size = (int32_t)strlen(text), pos = 0, first = size, last = size;
    while (pos < size) {
        int32_t start = pos;
        UChar32 ch;
        U8_NEXT((const uint8_t *)text, pos, size, ch);
        if (!space(ch)) {
            if (first == size) first = start;
            last = pos;
        }
    }
    char *clean = allocate((size_t)(last - first) + 1);
    memcpy(clean, text + first, (size_t)(last - first));
    clean[last - first] = '\0';
    return clean;
}

/* Root-locale lowercase matches JavaScript's toLowerCase for existing IDs. */
char *id_key(const char *text) {
    UErrorCode status = U_ZERO_ERROR;
    UCaseMap *map = ucasemap_open("", 0, &status);
    if (U_FAILURE(status)) abort();
    int32_t length = ucasemap_utf8ToLower(map, NULL, 0, text, -1, &status);
    if (U_FAILURE(status) && status != U_BUFFER_OVERFLOW_ERROR) abort();
    status = U_ZERO_ERROR;
    char *key = allocate((size_t)length + 1);
    ucasemap_utf8ToLower(map, key, length + 1, text, -1, &status);
    ucasemap_close(map);
    if (U_FAILURE(status)) abort();
    return key;
}

static bool email_ok(const char *text) {
    if (!*text) return true;
    const char *at = strchr(text, '@');
    if (!at || at == text || strchr(at + 1, '@')) return false;
    /* JS's email rule permits multiple dots on either side of the final dot. */
    bool dot = false;
    for (const char *p = at + 1; *p; ++p)
        if (*p == '.' && p > at + 1 && p[1]) dot = true;
    for (int32_t i = 0, n = (int32_t)strlen(text); i < n;) {
        UChar32 ch;
        U8_NEXT((const uint8_t *)text, i, n, ch);
        if (space(ch)) return false;
    }
    return dot;
}

static int semester_value(const json_t *value) {
    double number = 0;
    if (json_is_number(value)) number = json_number_value(value);
    else if (json_is_string(value)) {
        char *s = trim(json_string_value(value)), *end;
        number = strtod(s, &end);
        bool valid = end != s && *end == '\0';
        free(s);
        if (!valid) return 0;
    }
    return number >= 1 && number <= 8 && (int)number == number ? (int)number : 0;
}

bool student_read(const json_t *input, Student *out, char error[ERROR_SIZE]) {
    static const struct { const char *key, *label; int limit; bool required; } fields[] = {
        {"name", "Full name", 100, true}, {"email", "Email", 180, false},
        {"phone", "Phone", 40, false}, {"address", "Address", 300, false},
        {"id", "Student ID", 40, true}, {"department", "Department", 100, true}
    };
    if (!json_is_object(input)) {
        strcpy(error, "Each student record must be an object.");
        return false;
    }
    json_t *data = json_object();
    for (size_t i = 0; i < sizeof fields / sizeof fields[0]; ++i) {
        json_t *v = json_object_get(input, fields[i].key);
        if (v && !json_is_null(v) && !json_is_string(v)) {
            snprintf(error, ERROR_SIZE, "%s must be text.", fields[i].label);
            goto invalid;
        }
        char *clean = trim(json_is_string(v) ? json_string_value(v) : "");
        if (fields[i].required && !*clean)
            snprintf(error, ERROR_SIZE, "%s is required.", fields[i].label);
        else if (text_units(clean) > fields[i].limit)
            snprintf(error, ERROR_SIZE, "%s is too long.", fields[i].label);
        else if (!strcmp(fields[i].key, "email") && !email_ok(clean))
            strcpy(error, "Enter a valid email address.");
        if (!*error) json_object_set_new(data, fields[i].key, json_string(clean));
        free(clean);
        if (*error) goto invalid;
    }
    int semester = semester_value(json_object_get(input, "semester"));
    if (!semester) {
        strcpy(error, "Choose a semester from 1 to 8.");
        goto invalid;
    }
    json_t *state = json_object_get(input, "status");
    const char *status = !state || json_is_null(state) ? "Active" : json_string_value(state);
    if (!status || (strcmp(status, "Active") && strcmp(status, "On leave") && strcmp(status, "Graduated"))) {
        strcpy(error, "Choose a valid enrollment status.");
        goto invalid;
    }
    json_object_set_new(data, "semester", json_integer(semester));
    json_object_set_new(data, "status", json_string(status));
    out->data = data;
    out->key = id_key(json_string_value(json_object_get(data, "id")));
    return true;
invalid:
    json_decref(data);
    return false;
}

void student_free(Student *student) {
    free(student->key);
    json_decref(student->data);
}

/* Merge two sorted subarrays. The scratch array is shared across recursion. */
static void merge_sort(Student *items, Student *scratch, size_t start, size_t end) {
    if (end - start < 2) return;
    size_t mid = start + (end - start) / 2;
    merge_sort(items, scratch, start, mid);
    merge_sort(items, scratch, mid, end);
    size_t left = start, right = mid;
    for (size_t i = start; i < end; ++i) {
        if (right == end || (left < mid && strcmp(items[left].key, items[right].key) <= 0))
            scratch[i] = items[left++];
        else
            scratch[i] = items[right++];
    }
    memcpy(items + start, scratch + start, (end - start) * sizeof *items);
}

json_t *prepare_import(const json_t *backup, char error[ERROR_SIZE], int *status) {
    const json_t *records = json_object_get(backup, "students");
    if (!json_is_number(json_object_get(backup, "version")) ||
        json_number_value(json_object_get(backup, "version")) != 1 || !json_is_array(records)) {
        strcpy(error, "Choose a JSON backup exported from CampusDesk.");
        return NULL;
    }
    size_t count = json_array_size(records);
    if (count > MAX_IMPORT) {
        *status = 413;
        strcpy(error, "Split this backup into files of up to 5,000 students.");
        return NULL;
    }
    Student *items = allocate(count * sizeof *items);
    size_t used = 0;
    json_t *rows = NULL;
    for (; used < count; ++used) {
        char why[ERROR_SIZE] = "";
        if (!student_read(json_array_get(records, used), &items[used], why)) {
            snprintf(error, ERROR_SIZE, "Record %zu. %.150s", used + 1, why);
            goto done;
        }
    }
    Student *scratch = allocate(count * sizeof *scratch);
    merge_sort(items, scratch, 0, count);
    free(scratch);
    for (size_t i = 1; i < count; ++i) {
        if (!strcmp(items[i - 1].key, items[i].key)) {
            strcpy(error, "The backup contains duplicate student IDs.");
            goto done;
        }
    }
    rows = json_array();
    for (size_t i = 0; i < count; ++i)
        json_array_append_new(rows, json_pack("{s:s,s:O}", "id_key", items[i].key, "data", items[i].data));
done:
    for (size_t i = 0; i < used; ++i) student_free(&items[i]);
    free(items);
    return rows;
}

/* Knuth–Morris–Pratt prepares the failure table once for the whole request. */
bool search_init(Search *search, const char *text) {
    int units = text_units(text);
    if (units < 0) return false;
    char *clean = trim(text);
    search->pattern = id_key(clean);
    free(clean);
    search->length = strlen(search->pattern);
    search->prefix = allocate(search->length * sizeof *search->prefix);
    if (!search->length) return true;
    search->prefix[0] = 0;
    for (size_t i = 1, j = 0; i < search->length; ++i) {
        while (j && search->pattern[i] != search->pattern[j]) j = search->prefix[j - 1];
        if (search->pattern[i] == search->pattern[j]) ++j;
        search->prefix[i] = j;
    }
    return true;
}

static bool contains(const Search *search, const char *value) {
    char *text = id_key(value);
    bool found = false;
    for (size_t i = 0, j = 0; text[i]; ++i) {
        while (j && text[i] != search->pattern[j]) j = search->prefix[j - 1];
        if (text[i] == search->pattern[j]) ++j;
        if (j == search->length) { found = true; break; }
    }
    free(text);
    return found;
}

bool search_matches(const Search *search, const json_t *student) {
    if (!search->length) return true;
    static const char *fields[] = {"name", "id", "email", "phone", "address"};
    for (size_t i = 0; i < sizeof fields / sizeof fields[0]; ++i) {
        const char *value = json_string_value(json_object_get(student, fields[i]));
        if (value && contains(search, value)) return true;
    }
    return false;
}

void search_free(Search *search) {
    free(search->pattern);
    free(search->prefix);
}
