#!/bin/sh
# The existing Render service uses npm ci as its build hook on Debian Bookworm.
# Prefer system development packages. For a bare native image, unpack signed
# Debian packages into the build directory without modifying the host.
set -eu
if pkg-config --exists libevent jansson icu-uc libpq openssl; then
  exec make build/campusdesk test
fi
. /etc/os-release
case "$VERSION_CODENAME" in
  bookworm) runtime_libs="libevent-2.1-7 libicu72 libssl3" ;;
  trixie) runtime_libs="libevent-2.1-7t64 libicu76 libssl3t64" ;;
  *) echo "Install the development packages listed in README.md, then run make." >&2; exit 1 ;;
esac
mkdir -p build/deps/debs build/deps/lists/partial build/lib
deps=$(cd build/deps && pwd)
arch=$(gcc -print-multiarch)
cat > "$deps/sources.list" <<SOURCES
deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian $VERSION_CODENAME main
deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian-security $VERSION_CODENAME-security main
SOURCES
# Render can have a newer PostgreSQL client installed from a different
# repository. Resolve our private dependency set solely from the signed indexes.
touch "$deps/status"
cat > "$deps/apt.conf" <<CONF
Dir::Etc::parts "-";
Dir::Etc::main "-";
Dir::State::status "$deps/status";
CONF
apt_private() {
  APT_CONFIG="$deps/apt.conf" /usr/bin/apt-get -o Dir::Etc::sourcelist="$deps/sources.list" -o Dir::Etc::sourceparts=- \
    -o Dir::State::lists="$deps/lists" -o Dir::Cache::pkgcache="" -o Dir::Cache::srcpkgcache="" "$@"
}
(
  cd "$deps/debs"
  apt_private update
  apt_private download libevent-dev libjansson-dev libicu-dev libpq-dev libssl-dev \
    libjansson4 libpq5 $runtime_libs
  for package in ./*.deb; do dpkg-deb -x "$package" "$deps/root"; done
)
libdir="$deps/root/usr/lib/$arch"
# Only ship libraries that the application uses. Keep transitive dependencies
# (such as ICU's character tables) next to the executable as well.
mkdir -p "$deps/runtime"
for library in libevent-2.1 libjansson libicuuc libicudata libpq libssl libcrypto; do
  cp -P "$libdir/$library".so.* "$deps/runtime/"
done
# Replace directory entries atomically so a running local API can finish using
# the old shared libraries while the next build is prepared.
mv -f "$deps/runtime/"* build/lib/
make CPPFLAGS="-I$deps/root/usr/include -I$deps/root/usr/include/$arch -I$deps/root/usr/include/postgresql" \
  LDFLAGS="-L$libdir" build/campusdesk test
rm -rf "$deps"
