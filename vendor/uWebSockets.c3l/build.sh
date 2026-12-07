#!/usr/bin/env bash
# Builds <platform>/libuws.a: uSockets, the uWebSockets headers' C++ and the
# extern "C" shim that uws.c3 binds. Run it from the project directory (it
# reads macos-min-version from ./project.json) before c3c build. It fetches the
# sources only when missing and recompiles only when they changed.
#
# c3c's c-sources drive a C compiler only, so the C++ has to be built here.
set -euo pipefail
PROJECT=$PWD
cd "$(dirname "$0")"

UWS=upstream
case "$(uname -m)" in
    arm64|aarch64) ARCH=aarch64 ;;
    x86_64|amd64) ARCH=x64 ;;
    *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac
if [[ "$(uname -s)" == Darwin ]]; then
    PLATFORM=macos-$ARCH
    CC=${CC:-clang}
    CXX=${CXX:-clang++}
else
    PLATFORM=linux-$ARCH
    CC=${CC:-cc}
    CXX=${CXX:-c++}
fi
OBJ=obj/$PLATFORM
OUT=$PLATFORM/libuws.a

# Only uWebSockets/src and uSockets/src are compiled (TLS uses the system
# OpenSSL, zlib is off), so the other submodules are skipped: the fuzzing
# corpora, boringssl, lsquic and libdeflate are ~1.3 GB. This fetches ~2 MB.
if [[ ! -d "$UWS/uSockets/src" ]]; then
    echo "fetching uWebSockets v20.80.0..." >&2
    rm -rf "$UWS"
    git -c advice.detachedHead=false clone -q --depth 1 --branch v20.80.0 \
        https://github.com/uNetworking/uWebSockets.git "$UWS" >&2
    git -C "$UWS" submodule update -q --init --depth 1 uSockets >&2
fi

# Up to date: nothing here is newer than the archive.
if [[ -f "$OUT" && -z "$(find build.sh shim "$UWS/src" "$UWS/uSockets/src" -newer "$OUT" -print -quit)" ]]; then
    exit 0
fi
echo "building $OUT..." >&2
mkdir -p "$OBJ" "$PLATFORM"

# Static responses serialize their immutable headers once. This writes only
# that block; uWS still owns status, Date, framing and socket lifecycle.
python3 - "$UWS/src/HttpResponse.h" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text()
marker = '    /* Write an HTTP header with string value */'
addition = '''    /* A serialized header block from runtime-owned static responses. */
    HttpResponse *writeHeaders(std::string_view headers) {
        writeStatus(HTTP_200_OK);
        Super::write(headers.data(), (int) headers.length());
        return this;
    }

'''
if addition not in s:
    if marker not in s:
        raise SystemExit('unrecognized uWebSockets header writer')
    s = s.replace(marker, addition + marker, 1)
p.write_text(s)
PY

# A clean FIN can accompany unread data. An EV_EOF with a socket error in
# fflags is a reset: discard its buffered requests before entering handlers.
python3 - "$UWS/uSockets/src/eventing/epoll_kqueue.c" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text()
replacement = '''const struct kevent *ready = &loop->ready_polls[loop->current_ready_poll];
                int error = (ready->flags & EV_ERROR) || ((ready->flags & EV_EOF) && ready->fflags);'''
for old in [
    'int error = loop->ready_polls[loop->current_ready_poll].flags & (EV_ERROR | EV_EOF);',
    'int error = loop->ready_polls[loop->current_ready_poll].flags & EV_ERROR;',
]:
    s = s.replace(old, replacement)
if replacement not in s:
    raise SystemExit('unrecognized uSockets kqueue error handling')
p.write_text(s)
PY

# macOS coalesces kqueue timers armed with the default leeway, so a 1 ms timer
# often fires a millisecond late. Arm them in microseconds as critical.
python3 - "$UWS/uSockets/src/eventing/epoll_kqueue.c" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text()
s = s.replace(
    'EV_ADD | (repeat_ms ? 0 : EV_ONESHOT), 0, ms, internal_cb);',
    'EV_ADD | (repeat_ms ? 0 : EV_ONESHOT), NOTE_USECONDS | NOTE_CRITICAL, (int64_t) ms * 1000, internal_cb);')
p.write_text(s)
PY

# A TLS peer that sends close_notify right behind its last records made
# uSockets drop the data decoded in that same call. Emit it before closing.
# Read gate: the runtime bounds JS work per loop iteration. Deferring a request
# after uWS has parsed it breaks pipelining (uWS closes a socket that parses a
# second request while the first response is pending), so the budget is
# enforced here instead: while the gate returns nonzero a readable socket is
# skipped, and its data waits in the kernel (polling is level-triggered) for
# the next iteration. Every request in one read is then dispatched in order.
python3 - "$UWS/uSockets/src/loop.c" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text()
decl = """/* Runtime-owned gate: nonzero postpones reading a socket to the next loop iteration. */
int (*us_runtime_read_gate)(void) = 0;
void us_runtime_set_read_gate(int (*gate)(void)) { us_runtime_read_gate = gate; }

"""
fn = "void us_internal_dispatch_ready_poll(struct us_poll_t *p, int error, int events) {"
use = """            if (events & LIBUS_SOCKET_READABLE) {
                if (us_runtime_read_gate && us_runtime_read_gate()) {
                    return;
                }
"""
old = "            if (events & LIBUS_SOCKET_READABLE) {\n"
if decl not in s:
    if fn not in s or s.count(old) != 1:
        raise SystemExit('unrecognized uSockets readable dispatch')
    s = s.replace(fn, decl + fn, 1)
    s = s.replace(old, use, 1)
p.write_text(s)
PY

python3 - "$UWS/uSockets/src/crypto/openssl.c" <<'PY'
import sys
p = sys.argv[1]
s = open(p).read()
old = "                // terminate connection here\n                return us_internal_ssl_socket_close(s, 0, NULL);"
new = ("                // terminate connection here\n"
       "                if (read) {\n"
       "                    context = (struct us_internal_ssl_socket_context_t *) us_socket_context(0, &s->s);\n"
       "                    s = context->on_data(s, loop_ssl_data->ssl_read_output + LIBUS_RECV_BUFFER_PADDING, read);\n"
       "                    if (us_socket_is_closed(0, &s->s)) return s;\n"
       "                }\n"
       "                return us_internal_ssl_socket_close(s, 0, NULL);")
if old in s:
    s = s.replace(old, new, 1)

# OpenSSL 3 deprecated the raw DH APIs. Preserve custom parameter files,
# using EVP_PKEY; set0 transfers ownership only when it succeeds.
start = s.index('        /* Set up ephemeral DH parameters')
end = s.index('        /* OWASP Cipher String', start)
new_dh = '''        /* Set up ephemeral DH parameters using OpenSSL 3 EVP APIs. */
        BIO *paramfile = BIO_new_file(options.dh_params_file_name, "r");
        if (!paramfile) {
            free_ssl_context(ssl_context);
            return NULL;
        }

        EVP_PKEY *dh_params = PEM_read_bio_Parameters(paramfile, NULL);
        BIO_free(paramfile);
        if (!dh_params || (!EVP_PKEY_is_a(dh_params, "DH") && !EVP_PKEY_is_a(dh_params, "DHX"))) {
            EVP_PKEY_free(dh_params);
            free_ssl_context(ssl_context);
            return NULL;
        }

        if (SSL_CTX_set0_tmp_dh_pkey(ssl_context, dh_params) != 1) {
            EVP_PKEY_free(dh_params);
            free_ssl_context(ssl_context);
            return NULL;
        }

'''
s = s[:start] + new_dh + s[end:]
open(p, "w").write(s)
PY

# OpenSSL for TLS sockets (fetch, net, serve); no zlib, since permessage-deflate
# is never negotiated.
if [[ "$(uname -s)" == Darwin ]]; then
    SSL=$(brew --prefix openssl@3)
    if [ ! -f "$SSL/lib/libssl.3.dylib" ]; then
        echo "openssl@3 is missing; install it with: brew install openssl@3" >&2
        exit 1
    fi
    # Read the shared deployment target rather than defaulting to the host OS.
    # The project's macos-min-version, so the archive and the binary agree.
    DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-$(python3 - "$PROJECT/project.json" <<'PY'
import re, sys
from pathlib import Path
match = re.search(r'"macos-min-version"\s*:\s*"([0-9.]+)"', Path(sys.argv[1]).read_text())
if not match:
    raise SystemExit('project.json must define macos-min-version')
print(match[1])
PY
)}
    PLATFORM_FLAGS=(-mmacosx-version-min="$DEPLOYMENT_TARGET" -I"$SSL/include")
else
    if [ ! -f /usr/include/openssl/ssl.h ]; then
        echo "OpenSSL headers are missing; install libssl-dev (Debian) or openssl-devel (Fedora)" >&2
        exit 1
    fi
    PLATFORM_FLAGS=(-fPIC)
fi
CFLAGS=(-O3 "${PLATFORM_FLAGS[@]}" -std=c11 -DLIBUS_USE_OPENSSL -I"$UWS/uSockets/src")
CXXFLAGS=(-O3 "${PLATFORM_FLAGS[@]}" -std=c++20 -DUWS_NO_ZLIB -DLIBUS_USE_OPENSSL
          -I"$UWS/src" -I"$UWS/uSockets/src")

# epoll_kqueue.c covers kqueue on macOS and epoll on Linux; the libuv, gcd,
# io_uring and quic backends are not compiled in.
for f in bsd context loop socket udp; do
    "$CC" "${CFLAGS[@]}" -c "$UWS/uSockets/src/$f.c" -o "$OBJ/$f.o"
done
"$CC" "${CFLAGS[@]}" -c "$UWS/uSockets/src/eventing/epoll_kqueue.c" -o "$OBJ/epoll_kqueue.o"
"$CC" "${CFLAGS[@]}" -c "$UWS/uSockets/src/crypto/openssl.c" -o "$OBJ/openssl.o"
"$CXX" "${CXXFLAGS[@]}" -c "$UWS/uSockets/src/crypto/sni_tree.cpp" -o "$OBJ/sni_tree.o"

"$CXX" "${CXXFLAGS[@]}" -c shim/uws_shim.cpp -o "$OBJ/uws_shim.o"
"$CC" "${CFLAGS[@]}" -c shim/timer_shim.c -o "$OBJ/timer_shim.o"

rm -f "$OUT"
ar rcs "$OUT" "$OBJ"/*.o
echo "built $OUT" >&2
