#ifndef CAMPUSDESK_STUDENTS_H
#define CAMPUSDESK_STUDENTS_H

#include <jansson.h>
#include <stdbool.h>

#define ERROR_SIZE 192
#define MAX_IMPORT 5000

typedef struct {
    char *key;
    json_t *data;
} Student;

typedef struct {
    char *pattern;
    size_t length;
    size_t *prefix;
} Search;

void *allocate(size_t size);
int text_units(const char *text);
char *id_key(const char *text);
bool student_read(const json_t *input, Student *out, char error[ERROR_SIZE]);
void student_free(Student *student);
json_t *prepare_import(const json_t *backup, char error[ERROR_SIZE], int *status);
bool search_init(Search *search, const char *text);
bool search_matches(const Search *search, const json_t *student);
void search_free(Search *search);

#endif
