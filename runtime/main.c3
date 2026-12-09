// bkr: a JavaScript runtime on boomkat and uWebSockets.
// 
//     bkr [permission flags] script.js [args...]
module bkr;

import boomkat;
import boomkat::hstring;
import std::io;
import std::collections::list;
import libc;
import uws;

const String PRELUDE = $embed("js/prelude.js");
const String FETCH   = $embed("js/fetch.js");

struct Builtin {
    String name;
    String source;
}

const Builtin[] BUILTINS = {
    { "http", $embed("js/http.js") },
    { "path", $embed("js/path.js") },
    { "net", $embed("js/net.js") },
    { "file", $embed("js/file.js") },
    { "process", $embed("js/process.js") },
    { "permissions", $embed("js/permissions.js") },
    { "typescript", $embed("js/typescript.js") },
    { "crypto", $embed("js/crypto.js") },
    { "test", $embed("js/test.js") },
    { "repl", $embed("js/repl.js") },
    { "args", $embed("js/args.js") },
};


fn void exit_now() {
    if (g_runtime.worker) {
        if (g_runtime.exit_code) worker_report_error(g_runtime.rt.last_error());
        worker_stop();
        g_runtime.engine.request_interrupt();
        return;
    }
    close_sqlite();
    $if $feat(OP_PROFILE):
        boomkat::vm::opprof_dump();
    $endif
    libc::exit(g_runtime.exit_code);
}

// ---- core natives ----


fn void on_immediates(void* user) {
    g_runtime.immediate_armed = false;
    unhold();
    (void)call_js(g_runtime.immediate_fire, { });
}

// immediateArm(): run __bk.immediateFire on the next loop turn.
fn void js_immediate_arm(JsCtx ctx, void* udata) {
    if (g_runtime.immediate_armed) return;
    g_runtime.immediate_armed = true;
    hold();
    uws::loop_defer(g_runtime.loop, &on_immediates, null);
}

fn void js_now(JsCtx ctx, void* udata) => ctx.ret_number((double)monotonic_ns() / 1e6);

fn bool url_char(char c) {
    if (c.is_alnum()) return true;
    return !@catch("-._~!$&'()*+,;=:@/?".index_of_char(c));
}

// Plain http(s) URLs only. Returns slash | query << 16 | colon << 32, with
// 0xFFFF for an absent part, or -1 for anything the general parser must see.
fn long url_fast_flags(String u) {
    usz lead = u.starts_with("http://") ? 7 : u.starts_with("https://") ? 8 : 0;
    if (!lead || u.len >= 0xFFFF) return -1;
    usz slash = u.len;
    usz query = 0xFFFF;
    usz colon = 0xFFFF;
    for (usz i = lead; i < u.len; i++) {
        char c = u[i];
        if (!url_char(c)) return -1;
        if (slash == u.len) {
            if (c == '/') {
                slash = i;
                continue;
            }
            if (c == '@' || c == '?' || c.is_upper()) return -1;
            if (c == ':') {
                colon = i;
                continue;
            }
            if (colon != 0xFFFF && !c.is_digit()) return -1;
            continue;
        }
        if (c == '?' && query == 0xFFFF) query = i;
        if (c == '.' && query == 0xFFFF && u[i - 1] == '/') {
            bool one = i + 1 == u.len || u[i + 1] == '/' || u[i + 1] == '?';
            bool two = i + 1 < u.len && u[i + 1] == '.' && (i + 2 == u.len || u[i + 2] == '/' || u[i + 2] == '?');
            if (one || two) return -1;
        }
    }
    if (slash == lead || (colon != 0xFFFF && colon + 1 == slash) || colon == lead) return -1;
    // A port past 65535, or one with a leading zero, takes the general path.
    if (colon != 0xFFFF && (slash - colon - 1 > 5 || u[colon + 1] == '0' || (u[colon + 1:slash - colon - 1].to_int() ?? 65536) > 65535)) return -1;
    return (long)(slash | query << 16 | colon << 32);
}

fn void js_url_fast(JsCtx ctx, void* udata) {
    ctx.ret_number((double)url_fast_flags((String)ctx.arg(0).bytes()));
}

extern fn void arc4random_buf(void* buf, usz n);

// Fills a byte buffer in place. bytes() of a string is the engine's own
// storage, so only a buffer will do.
// lastOp() -> the id of the operation bk.op() started last. Read right after
// the call, it names that operation, so it can be cancelled.
fn void js_last_op(JsCtx ctx, void* udata) => ctx.ret_number((double)g_runtime.next_op);

fn void js_random(JsCtx ctx, void* udata) {
    if (!ctx.arg(0).is_bytes()) return ctx.throw_error(TYPE, "random expects a byte buffer");
    char[] b = ctx.arg(0).bytes();
    if (b.len) arc4random_buf(b.ptr, b.len);
}

fn void js_encode(JsCtx ctx, void* udata) {
    @pool() {
        String s = ctx.arg(0).as_string() ?? "";
        ctx.ret_bytes(copy_bytes(s));
    };
}

// decode(bytes, fatal) -> string, or null when fatal and the bytes are not
// UTF-8. Invalid sequences otherwise become U+FFFD.
fn void js_decode(JsCtx ctx, void* udata) {
    char[] b = ctx.arg(0).bytes();
    @pool() {
        String? s = utf8_clean(b, ctx.arg(1).as_bool() ?? false);
        if (catch s) {
            ctx.ret_null();
            return;
        }
        ctx.ret_string(s);
    };
}

faultdef INVALID_UTF8;

fn String? utf8_clean(char[] b, bool fatal) {
    usz bad = utf8_valid_prefix(b);
    if (bad == b.len) return (String)b;
    if (fatal) return INVALID_UTF8~;
    DString out = dstring::temp_with_capacity(b.len + 8);
    while (b.len) {
        usz ok = utf8_valid_prefix(b);
        out.append((String)b[:ok]);
        if (ok == b.len) break;
        out.append("\xEF\xBF\xBD");
        b = b[ok + utf8_bad_len(b[ok..])..];
    }
    return out.str_view();
}

fn usz utf8_seq_len(char[] b) {
    char c  = b[0];
    usz n;
    uint lo = 0x80;
    uint hi = 0xBF;
    switch {
        case c < 0x80: return 1;
        case c >= 0xC2 && c < 0xE0: n = 2;
        case c == 0xE0: n = 3; lo = 0xA0;
        case c == 0xED: n = 3; hi = 0x9F;
        case c > 0xE0 && c < 0xF0: n = 3;
        case c == 0xF0: n = 4; lo = 0x90;
        case c == 0xF4: n = 4; hi = 0x8F;
        case c > 0xF0 && c < 0xF4: n = 4;
        default: return 0;
    }
    if (b.len < n || b[1] < lo || b[1] > hi) return 0;
    for (usz i = 2; i < n; i++) if (b[i] & 0xC0 != 0x80) return 0;
    return n;
}

fn usz utf8_valid_prefix(char[] b) {
    if (hstring::check_is_ascii(b)) return b.len;
    usz i = 0;
    while (i < b.len) {
        if (b[i] < 0x80) {
            i++;
            continue;
        }
        usz n = utf8_seq_len(b[i..]);
        if (!n) return i;
        i += n;
    }
    return i;
}

// One U+FFFD per maximal invalid subpart, as the Encoding spec has it.
fn usz utf8_bad_len(char[] b) {
    usz i = 1;
    while (i < b.len && i < 4 && b[i] & 0xC0 == 0x80 && !utf8_seq_len(b[i..])) i++;
    return b[0] >= 0xC2 && b[0] < 0xF5 ? i : 1;
}

fn void js_cwd(JsCtx ctx, void* udata) {
    @pool() {
        ctx.ret_string((String)(path::tcwd() ?? (Path)"/"));
    };
}

fn void js_print(JsCtx ctx, void* udata) {
    char[] b = ctx.arg(1).bytes();
    CInt fd  = ctx.arg(0).as_int(1) == 2 ? 2 : 1;
    while (b.len) {
        sz n = libc::write(fd, b.ptr, b.len);
        if (n <= 0) break;
        b = b[n..];
    }
}

fn Perm? JsArg.perm(self) => perm_named(self.as_string() ?? "");

fn String JsArg.perm_item(self, Perm p) {
    String item = self.as_string() ?? "";
    if (item.len && (p == READ || p == WRITE)) return canonical(item);
    return item;
}

fn void js_perm_query(JsCtx ctx, void* udata) {
    @pool() {
        Perm? p = ctx.arg(0).perm();
        if (catch p) return;
        String item =  ctx.arg(1).perm_item(p);
        int port    = -1;
        if (p == NET) {
            HostPort hp = split_host_port(item);
            item = hp.host;
            port = hp.port;
        }
        ctx.ret_number(query(p, item, port).ordinal);
    };
}

fn void js_perm_request(JsCtx ctx, void* udata) {
    @pool() {
        Perm? p = ctx.arg(0).perm();
        if (catch p) return;
        String item =  ctx.arg(1).perm_item(p);
        int port    = -1;
        if (p == NET) {
            HostPort hp = split_host_port(item);
            item = hp.host;
            port = hp.port;
        }
        PermState s = query(p, item, port);
        if (s == PROMPT) s = ask(p, item.len ? item : "*", port) ? GRANTED : DENIED;
        ctx.ret_number(s.ordinal);
    };
}

fn void js_perm_revoke(JsCtx ctx, void* udata) {
    @pool() {
        Perm? p = ctx.arg(0).perm();
        if (catch p) return;
        revoke(p, ctx.arg(1).perm_item(p));
    };
}

struct HostPort {
    String host;
    int port;
}

fn HostPort split_host_port(String s) {
    if (try colon = s.rindex_of_char(':')) {
        if (try port = s[colon + 1..].to_int()) return { s[:colon], port };
    }
    return { s, -1 };
}

const Native[] CORE_NATIVES = {
    { "queueMicrotask", &js_queue_microtask, 1 },
    { "op", &js_op, 9 },
    { "lastOp", &js_last_op, 0 },
    { "immediateArm", &js_immediate_arm, 0 },
    { "now", &js_now, 0 },
    { "urlFast", &js_url_fast, 1 },
    { "random", &js_random, 1 },
    { "encode", &js_encode, 1 },
    { "decode", &js_decode, 2 },
    { "cwd", &js_cwd, 0 },
    { "print", &js_print, 2 },
    { "permQuery", &js_perm_query, 2 },
    { "permRequest", &js_perm_request, 2 },
    { "permRevoke", &js_perm_revoke, 2 },
};

// ---- modules ----

// Built-ins are defined up front; anything else is a file, by path or
// relative to its importer. A bare name that is not a built-in is an error.
//
// Imports are reads: with import attributes (json, text, bytes) they hand a
// file's contents to the script. The entry script's directory tree holds the
// app's own modules and imports freely; anything else needs a read grant.
// Candidates are probed as the engine's default reader does (exact name, the
// .ts twin of a .js name, then extensions), each checked on its real path.
fn char[]? read_module(String name, void* udata) {
    if (!name.starts_with("/")) return MODULE_NOT_FOUND~;
    @pool() {
        List{String} candidates;
        candidates.tinit();
        candidates.push(name);
        foreach (pair : TS_TWINS) {
            if (name.ends_with(pair[0])) candidates.push(string::tformat("%s%s", name[:name.len - pair[0].len], pair[1]));
        }
        foreach (ext : PROBE_EXTS) candidates.push(string::tformat("%s%s", name, ext));
        foreach (c : candidates) {
            String real = canonical(c);
            if (!can_import(real)) {
                park_error("PERMISSION_DENIED", string::tformat("read access to \"%s\" denied; run with --allow-read", c));
                return MODULE_NOT_FOUND~;
            }
            char[]? data = file::load(mem, real);
            if (catch data) continue;
            if (!data.len) {
                free(data.ptr);
                return MODULE_NOT_FOUND~;
            }
            return data;
        }
    };
    return MODULE_NOT_FOUND~;
}

const String[2][3] TS_TWINS = { { ".js", ".ts" }, { ".mjs", ".mts" }, { ".cjs", ".cts" } };
const String[6] PROBE_EXTS = { ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs" };

// The entry script's directory, canonical. Set once by parse_args, before
// any worker thread starts, and shared by all of them.
String g_module_root;

fn bool can_import(String real) {
    if (grant(READ).denies(READ, real, -1)) return false;
    return path_match(g_module_root, real) || check_path(READ, real);
}

// Leaves an error for the engine to throw in place of "Cannot find module".
fn void park_error(String code, String message) {
    JsValue? error = system_error(code, message);
    if (catch error) return;
    defer g_runtime.rt.release(error);
    TVal tv;
    if (!g_runtime.rt.load(error, &tv)) return;
    Heap* h = g_runtime.rt.rt.heap;
    h.shade_root_tval(tv);
    h.error_value = tv;
    h.has_error = true;
}

faultdef MODULE_NOT_FOUND, USAGE;

// Set by --jit; only an engine built with the SLJIT feature accepts it.
bool g_jit;

fn JsValue? bk_get(String name) => g_runtime.rt.get(g_runtime.bk, name);

fn void? boot() {
    g_runtime.loop = uws::loop();
    g_runtime.engine.set_module_reader(&read_module);
    g_runtime.engine.create()!;
    if (g_jit) {
        $if $feat(SLJIT):
            g_runtime.engine.set_jit();
            g_runtime.engine.set_jit_opt();
        $else
            io::eprintn("error: --jit needs an engine built with the JIT");
            return USAGE~;
        $endif
    }
    g_runtime.rt.create(&g_runtime.engine)!;
    install_natives(CORE_NATIVES)!;
    install_natives(WEB_NATIVES)!;
    install_natives(HTTP_NATIVES)!;
    install_natives(RES_NATIVES)!;
    install_natives(NET_NATIVES)!;
    install_natives(FS_NATIVES)!;
    install_natives(PROC_NATIVES)!;
    install_natives(TIMER_NATIVES)!;
    install_natives(IMMEDIATE_NATIVES)!;
    install_natives(TRANSPILE_NATIVES)!;
    install_natives(CRYPTO_NATIVES)!;
    install_natives(SUBTLE_NATIVES)!;
    install_natives(WORKER_NATIVES)!;
    install_natives(WS_NATIVES)!;
    install_natives(ZLIB_NATIVES)!;
    install_natives(TEST_NATIVES)!;
    install_natives(REPL_NATIVES)!;
    g_runtime.rt.exec(PRELUDE, "<prelude>")!;
    g_runtime.rt.exec($embed("js/worker.js"), "<worker>")!;
    g_runtime.rt.exec(FETCH, "<fetch>")!;
    g_runtime.rt.exec($embed("js/websocket.js"), "<websocket>")!;
    define_internal_module()!;
    foreach (b : BUILTINS) g_runtime.rt.define_module(b.name, internal_source(b.source))!;
    if (init_sqlite()) {
        install_natives(SQLITE_NATIVES)!;
        g_runtime.rt.define_module("sqlite", internal_source($embed("js/sqlite.js")))!;
    }
    g_runtime.system_error_proto = bk_get("systemErrorPrototype")!;
    g_runtime.pending_ops.init(mem);
    g_runtime.immediate_fire = bk_get("immediateFire")!;
    g_runtime.dispatch = bk_get("dispatch")!;
    g_runtime.handled = bk_get("handled")!;
    g_runtime.failed = bk_get("failed")!;
    g_runtime.pump = bk_get("pump")!;
    g_runtime.drain = bk_get("drain")!;
    g_runtime.aborted = bk_get("aborted")!;
    g_runtime.unhandled = bk_get("unhandled")!;
    g_runtime.describe = bk_get("describe")!;
    init_guard();
    init_timers();
    init_immediates();
    init_res();
    init_http()!;
    init_ws()!;
    g_runtime.workers.init(mem);
    g_runtime.children.init(mem);
    g_runtime.worker_event = bk_get("workerEvent")!;
    // The boot scripts have taken the table; scripts must not reach it.
    if (!g_expose_internals) g_runtime.rt.exec("delete globalThis.__bk;", "<boot>")!;
}

// ---- the internal module ----

// Built-in modules take the native table by importing a module whose name is
// random per process, so user code cannot name it: a script that could call
// the natives directly would get around every check done in JS and could hand
// them arguments the JS wrappers never pass. Boot scripts get the table while
// it is still on the global, and boot deletes it after them.
String g_internal_name;
// --expose-internals keeps __bk on the global, for the runtime's own tests.
bool g_expose_internals;

fn void init_internal_name() {
    char[16] raw;
    arc4random_buf(&raw, raw.len);
    DString name = dstring::new(mem);
    name.append("bkr-internal:");
    foreach (b : raw) name.appendf("%02x", b);
    g_internal_name = name.str_view();
}

fn void? define_internal_module() {
    TVal table;
    if (!g_runtime.rt.load(g_runtime.bk, &table)) return boomkat::OUT_OF_MEMORY~;
    char[][1] names = { "default" };
    TVal[1] values = { table };
    if (!esm::define_native_module(g_runtime.rt.rt.heap, g_internal_name, names[..], values[..])) return boomkat::OUT_OF_MEMORY~;
}

fn String internal_source(String source) {
    return source.treplace("const bk = __bk;", string::tformat("import bk from \"%s\";", g_internal_name));
}

fn void usage() {
    io::eprintn(
        "usage: bkr check script.js | bkr check --browser [--import-map=file] entry... | bkr fmt [--check] [paths...] | bkr types [dir] | bkr [--allow-<perm>[=list]] [--deny-<perm>=list] [-A] [--prompt] [--no-sandbox] [-P | --config file] [--time-limit=ms] [--http-workers=1..64] script.js [args...] | bkr [flags] [repl] | bkr test [flags] [--watch] [--filter=text] [paths...]"
    );
    io::eprintn("permissions: net read write env run ffi sys import");
    io::eprintn("--http-processes=1..64 runs isolated HTTP processes behind a native socket dispatcher");
    io::eprintn("--jit compiles hot functions to native code (JIT-enabled builds only)");
}

fn void? parse_args(String[] argv) {
    String config = "";
    bool beside   = false;
    usz i         = 1;
    for (; i < argv.len; i++) {
        String a = argv[i];
        if (!a.starts_with("-")) break;
        if (a == "--config" && i + 1 < argv.len) {
            config = argv[++i];
            continue;
        }
        if (a == "-P") {
            beside = true;
            continue;
        }
        if (a == "--no-sandbox") {
            g_sandbox = false;
            continue;
        }
        if (a == "--expose-internals") {
            g_expose_internals = true;
            continue;
        }
        if (a == "--jit") {
            g_jit = true;
            continue;
        }
        if (a.starts_with("--time-limit=")) {
            g_runtime.time_limit_ms = a[13..].to_long() ?? USAGE~!;
            continue;
        }
        if (a.starts_with("--http-workers=")) {
            g_runtime.http_workers = a[15..].to_uint() ?? USAGE~!;
            if (g_runtime.http_workers < 1 || g_runtime.http_workers > 64) return USAGE~;
            continue;
        }
        if (a.starts_with("--http-processes=")) {
            g_runtime.http_processes = a[17..].to_uint() ?? USAGE~!;
            if (g_runtime.http_processes < 1 || g_runtime.http_processes > 64) return USAGE~;
            continue;
        }
        if (!parse_perm_flag(a)!) return USAGE~;
    }
    if (i >= argv.len) return USAGE~;
    if (g_runtime.http_processes && (g_runtime.http_workers > 1 || g_testing || g_repl)) return USAGE~;
    g_runtime.main = absolute(argv[i]).copy(mem);
    String entry_dir = g_runtime.main[:g_runtime.main.rindex_of_char('/')!!];
    g_module_root = canonical(entry_dir.len ? entry_dir : "/").copy(mem);
    g_runtime.args.init(mem);
    foreach (a : argv[i + 1..]) g_runtime.args.push(a);

    // A config file grants only when asked for: whoever can drop a
    // boomkat.toml beside a script must not grant that script anything.
    if (!config.len && beside) {
        config = string::tformat("%s/boomkat.toml", g_runtime.main[:g_runtime.main.rindex_of_char('/')!!]);
    }
    if (config.len) {
        // Flags win: they are applied again on top of the file.
        if (catch err = load_config(config)) {
            io::eprintfn("error: bad config %s: %s", config, err);
            return USAGE~;
        }
        for (usz j = 1; j < i; j++) (void)parse_perm_flag(argv[j]);
    }
    // The working directory is readable and writable by default.
    String cwd = (String)(path::tcwd() ?? (Path)"/");
    add_entry(READ, &grant(READ).allow, cwd, "");
    add_entry(WRITE, &grant(WRITE).allow, cwd, "");
}

extern fn CInt bkr_process_supervise(ZString* argv, CInt count);

fn int main(String[] argv) {
    defer close_sqlite();
    if (argv.len >= 2 && argv[1] == "fmt") return fmt::run(argv[2..]);
    if (argv.len >= 2 && argv[1] == "types") return types_main(argv[2..]);
    bool browser_check = browser_check_requested(argv);
    if (argv.len == 3 && argv[1] == "check" && !browser_check) {
        init_perms();
        return check_main(argv[2]);
    }
    if (argv.len >= 2 && argv[1] == "test" && watch_requested(argv)) {
        watch_tests(argv);
        return 0;
    }
    // No prompts unless --prompt (or a config's prompt = true) asks for them.
    init_perms();
    if (browser_check) {
        argv = browser_check_argv(argv);
    } else if (argv.len >= 2 && argv[1] == "test") {
        String[]? rewritten = test_argv(argv);
        if (catch rewritten) return 2;
        argv = rewritten;
    } else {
        argv = repl_argv(argv)!!;
    }
    if (catch parse_args(argv)) {
        usage();
        return 2;
    }
    // Spawn before any VM, event loop or native pool thread is initialized.
    // Child runtimes consume their private IPC descriptor inside the shim.
    @pool() {
        ZString[] native_args = mem::temp_array(ZString, argv.len + 1);
        foreach (i, arg : argv) native_args[i] = arg.zstr_tcopy();
        int status = bkr_process_supervise(native_args.ptr, (CInt)g_runtime.http_processes);
        if (status >= 0) return status;
    };
    init_internal_name();
    g_startup_path = ((ZString)libc::getenv("PATH") ?: (ZString)"/usr/bin:/bin").str_view().copy(mem);
    if (catch err = boot()) {
        io::eprintfn("error: bootstrap failed: %s: %s", err, g_runtime.rt.last_error());
        return 1;
    }
    char[]? src = g_testing ? TEST_RUNNER.copy(mem) : g_repl ? REPL_MAIN.copy(mem)
        : g_browser_check ? BROWSER_CHECK.copy(mem) : file::load(mem, g_runtime.main);
    if (catch err = src) {
        io::eprintfn("error: cannot read %s: %s", g_runtime.main, err);
        return 1;
    }
    apply_sandbox();
    // The main module's evaluation is a turn like any other: the limit covers it.
    if (g_runtime.time_limit_ms) start_watchdog(g_runtime.time_limit_ms);
    g_runtime.depth++;
    bool started = begin_dispatch();
    JsValue? ns = g_runtime.rt.eval_module((String)src, g_runtime.main);
    end_dispatch(started);
    g_runtime.depth--;
    if (catch err = ns) {
        (void)dispatch_error(err);
        return 1;
    }
    g_runtime.rt.release(ns);
    if (catch err = checkpoint()) (void)dispatch_error(err);
    flush_rejections();
    uws::loop_run();
    return g_runtime.exit_code;
}
