CC ?= cc
CFLAGS ?= -O2 -g
PACKAGES = libevent jansson icu-uc libpq openssl
CPPFLAGS += $(shell pkg-config --cflags $(PACKAGES))
SOURCES = backend/server.c backend/students.c backend/database.c
HEADERS = backend/students.h backend/database.h

build/campusdesk: $(SOURCES) $(HEADERS)
	mkdir -p build
	$(CC) $(CPPFLAGS) $(CFLAGS) -std=c17 -D_POSIX_C_SOURCE=200809L -Wall -Wextra -Wpedantic -o $@ $(SOURCES) $(LDFLAGS) -Wl,--disable-new-dtags,-rpath,'$$ORIGIN/lib' -levent -ljansson -licuuc -lpq -lcrypto

.PHONY: clean
clean:
	rm -f build/campusdesk build/test-students

.PHONY: test
test: build/test-students
	./build/test-students

build/test-students: tests/students.c backend/students.c backend/students.h
	mkdir -p build
	$(CC) $(CPPFLAGS) $(CFLAGS) -std=c17 -Wall -Wextra -Wpedantic -o $@ tests/students.c backend/students.c $(LDFLAGS) -Wl,--disable-new-dtags,-rpath,'$$ORIGIN/lib' -ljansson -licuuc
