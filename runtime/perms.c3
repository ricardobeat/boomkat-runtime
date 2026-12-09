// Permissions. Everything is denied until a flag, the config file or a
// prompt grants it. The state lives here, out of JS's reach, and every op
// that touches the outside world asks one of the check functions first.
module bkr;

import std::io;
import std::collections::list;
import libc;

enum Perm : char (String name) {
    NET    { "net" },
    READ   { "read" },
    WRITE  { "write" },
    ENV    { "env" },
    RUN    { "run" },
    FFI    { "ffi" },
    SYS    { "sys" },
    IMPORT { "import" },
}

struct Grant {
    bool all;
    List{String} allow;
    List{String} deny;
    // SQLite grants use the original pathname; other modules retain their
    // existing target-based checks.
    List{String} location_allow;
    List{String} location_deny;
}

struct Permissions {
    Grant[Perm::len] grants;
    bool prompt;
    bool locked; // an OS sandbox is applied; nothing can be widened
}


fn Grant* grant(Perm p) => &g_runtime.perms.grants[p.ordinal];

fn void init_perms() {
    foreach (&g : g_runtime.perms.grants) {
        g.allow.init(mem);
        g.deny.init(mem);
        g.location_allow.init(mem);
        g.location_deny.init(mem);
    }
}

// ---- matching ----

// "host", "host:port", "*.suffix", "[v6]:port", ":port".
fn bool net_match(String entry, String host, int port) {
    String eh = entry;
    String ep = "";
    if (entry.starts_with("[")) {
        sz close = entry.index_of_char(']') ?? entry.len - 1;
        eh = entry[1:close - 1];
        if (close + 1 < entry.len) ep = entry[close + 2..];
    } else if (entry.count(":") == 1) {
        sz colon = entry.index_of_char(':')!!;
        eh = entry[:colon];
        ep = entry[colon + 1..];
    }
    if (ep.len && (ep.to_int() ?? -2) != port) return false;
    if (!eh.len) return true;
    if (eh.starts_with("*.")) return host.ends_with(eh[1..]) || host == eh[2..];
    return eh == host;
}

fn bool path_match(String entry, String path) {
    if (!path.starts_with(entry)) return false;
    return path.len == entry.len || entry.ends_with("/") || path[entry.len] == '/';
}

// macOS volumes ignore case by default, and a path can reach the check in
// the case it was typed: there a path deny matches whatever the ASCII case.
// On a case-sensitive volume that denies a little more than was written.
fn bool path_deny_match(String entry, String path) {
    $if env::DARWIN:
        if (path.len < entry.len) return false;
        foreach (i, c : entry) if (ascii_lower(c) != ascii_lower(path[i])) return false;
        return path.len == entry.len || entry.ends_with("/") || path[entry.len] == '/';
    $else
        return path_match(entry, path);
    $endif
}

fn char ascii_lower(char c) => c >= 'A' && c <= 'Z' ? c + 32 : c;

fn bool name_match(String entry, String name) {
    if (entry.ends_with("*")) return name.starts_with(entry[:entry.len - 1]);
    return entry == name;
}

fn bool Perm.matches(self, String entry, String item, int port) {
    switch (self) {
        case NET: return net_match(entry, item, port);
        case READ:
        case WRITE: return path_match(entry, item);
        case RUN: return entry == item || (!entry.contains("/") && basename(item) == entry);
        default: return name_match(entry, item);
    }
}

fn bool Grant.denies(&self, Perm p, String item, int port) {
    foreach (e : self.deny) {
        if (p == READ || p == WRITE ? path_deny_match(e, item) : p.matches(e, item, port)) return true;
    }
    return false;
}

fn bool Grant.allows(&self, Perm p, String item, int port) {
    if (self.all) return true;
    // A run grant names one program, as a bare name or an absolute path;
    // deny rules keep matching any path by its basename.
    foreach (e : self.allow) if (p == RUN ? e == item : p.matches(e, item, port)) return true;
    return false;
}

enum PermState {
    GRANTED,
    PROMPT,
    DENIED,
}

// Every item ends up as a C string, which stops at the first NUL: a check on
// "secret\0" would pass where the call that follows reads "secret".
fn bool has_nul(String s) => @ok(s.index_of_char('\0'));

fn PermState query(Perm p, String item = "", int port = -1) {
    if (has_nul(item)) return DENIED;
    if (p == NET) item = normalize_host(item);
    Grant* g = grant(p);
    if (item.len) {
        if (g.denies(p, item, port)) return DENIED;
        if (g.allows(p, item, port)) return GRANTED;
    } else if (g.all && !g.deny.len()) {
        return GRANTED;
    }
    return g_runtime.perms.prompt && !g_runtime.perms.locked ? PROMPT : DENIED;
}

// ---- checking ----

fn bool check(Perm p, String item, int port = -1) {
    if (p == NET) item = normalize_host(item);
    switch (query(p, item, port)) {
        case GRANTED: return true;
        case DENIED: return false;
        case PROMPT: return ask(p, item, port);
    }
}

fn String describe(String item, int port) => port >= 0 ? string::tformat("%s:%d", item, port) : item;

// The prompt shows exactly what is asked for. A script chooses the item, so
// anything that could move the cursor, recolour or hide text, or pass for
// another character prints as \xNN: control bytes, DEL, the backslash itself
// and every byte outside ASCII.
fn String printable(String s) {
    DString out = dstring::temp();
    foreach (c : s) {
        if (c >= 0x20 && c < 0x7f && c != '\\') {
            out.append(c);
        } else {
            out.appendf("\\x%02x", c);
        }
    }
    return out.str_view();
}

extern fn CInt tcflush(CInt fd, CInt queue);
const CInt TCIFLUSH = env::DARWIN ? 1 : 0;

// y grants this item, all the whole category, n denies it for the session.
fn bool ask(Perm p, String item, int port) {
    File? tty = file::open("/dev/tty", "r+");
    if (catch tty) return false;
    defer (void)tty.close();
    String what = describe(item, port);
    while (true) {
        // Reset attributes the script's own output may have left on (hidden,
        // same colour as the background), show the cursor, start a new line.
        if (catch io::fprintf(&tty, "\e[0m\e[?25h\r\n\e[1m⚠ allow %s access to \"%s\"?\e[0m [y/n/all] ", p.name, printable(what))) return false;
        (void)tty.flush();
        // Only what is typed after the prompt appears answers it.
        tcflush(libc::fileno(tty.file), TCIFLUSH);
        String? line = io::treadline(&tty);
        if (catch line) return false;
        switch (line.trim()) {
            case "y":
                grant(p).allow.push(p == NET && port >= 0 ? what.copy(mem) : item.copy(mem));
                if (p == READ || p == WRITE) grant(p).location_allow.push(item.copy(mem));
                return true;
            case "all":
                grant(p).all = true;
                return true;
            case "n":
                grant(p).deny.push(what.copy(mem));
                if (p == READ || p == WRITE) grant(p).location_deny.push(item.copy(mem));
                return false;
        }
    }
}

// The name as given, then every address it resolved to. A grant by name
// covers public addresses only: reaching loopback or a private range needs
// that address granted, so a hostile DNS answer cannot turn a grant for
// example.com into one for the local network.
fn bool check_net(String host, int port) => check(NET, host, port);

fn bool check_net_addr(String host, String ip, int port) {
    Ip a = parse_ip(ip) ?? (Ip) { .v6 = true };
    // Deny rules come first and see every name the address goes by.
    if (denies_addr(ip, a, port)) return false;
    if (grant(NET).all) return true;
    if (host == ip || !a.internal()) return true;
    if (normalize_host(host) == "localhost" && a.loopback()) return true;
    return check(NET, ip, port);
}

fn bool denies_addr(String ip, Ip a, int port) {
    Grant* g = grant(NET);
    if (g.denies(NET, ip, port)) return true;
    if (try v4 = a.v4()) {
        if (g.denies(NET, string::tformat("%d.%d.%d.%d", v4[0], v4[1], v4[2], v4[3]), port)) return true;
    }
    // 0.0.0.0 and :: reach this host, as loopback does.
    if (a.loopback()) {
        foreach (name : (String[]) { "localhost", "127.0.0.1", "::1" }) if (g.denies(NET, name, port)) return true;
    }
    return false;
}

// Names are matched the way DNS reads them: case-blind, trailing dot or not.
fn String normalize_host(String host) {
    String h = host.ends_with(".") && host.len > 1 ? host[:host.len - 1] : host;
    foreach (c : h) if (c.is_upper()) return h.to_lower_tcopy();
    return h;
}

// ---- addresses ----

extern fn CInt inet_pton(CInt af, ZString src, void* dst);

struct Ip {
    bool v6;
    char[16] b; // IPv4 in the first four bytes
}

fn Ip? parse_ip(String text) {
    Ip a;
    ZString z = text.zstr_tcopy();
    if (inet_pton(AF_INET, z, &a.b) == 1) return a;
    a.v6 = true;
    if (inet_pton(AF_INET6, z, &a.b) == 1) return a;
    return NOT_AN_IP~;
}

faultdef NOT_AN_IP;

// The IPv4 address an IPv6 one carries: mapped (::ffff:a.b.c.d), compatible
// (::a.b.c.d), NAT64 (64:ff9b::a.b.c.d) or 6to4 (2002:aabb:ccdd::).
fn char[4]? Ip.v4(&self) {
    char[] b = self.b[..];
    if (!self.v6) return { b[0], b[1], b[2], b[3] };
    bool zero10 = true;
    for (int i = 0; i < 10; i++) zero10 &= b[i] == 0;
    bool mapped = zero10 && b[10] == 0xff && b[11] == 0xff;
    bool compat = zero10 && b[10] == 0 && b[11] == 0 && (b[12] | b[13]) != 0;
    bool nat64  = b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b;
    for (int i = 4; nat64 && i < 12; i++) nat64 &= b[i] == 0;
    if (mapped || compat || nat64) return { b[12], b[13], b[14], b[15] };
    if (b[0] == 0x20 && b[1] == 0x02) return { b[2], b[3], b[4], b[5] };
    return NOT_AN_IP~;
}

fn bool Ip.loopback(&self) {
    if (try v4 = self.v4()) return v4[0] == 127 || v4[0] == 0;
    bool zero15 = true;
    for (int i = 0; i < 15; i++) zero15 &= self.b[i] == 0;
    return zero15 && self.b[15] <= 1; // :: and ::1
}

// Loopback, private, link-local, shared (CGNAT), benchmarking, multicast and
// reserved ranges: anything that is not a public unicast address.
fn bool Ip.internal(&self) {
    if (self.loopback()) return true;
    if (try a = self.v4()) {
        return a[0] == 10 || (a[0] == 100 && (a[1] & 0xC0) == 64) || (a[0] == 169 && a[1] == 254)
            || (a[0] == 172 && (a[1] & 0xF0) == 16) || (a[0] == 192 && a[1] == 168)
            || (a[0] == 192 && a[1] == 0 && a[2] == 0) || (a[0] == 198 && (a[1] & 0xFE) == 18) || a[0] >= 224;
    }
    char[] b = self.b[..];
    return (b[0] & 0xFE) == 0xFC || (b[0] == 0xFE && (b[1] & 0x80) == 0x80) || b[0] == 0xFF;
}

// `path` must already be canonical (see canonical()).
fn bool check_path(Perm p, String path) => check(p, path);

fn bool check_env(String name) => check(ENV, name);

// `path` is absolute and lexically normalized. This deliberately checks
// a symlink's location rather than resolving its target.
fn bool check_path_location(Perm p, String path) {
    if (has_nul(path)) return false;
    Grant* g = grant(p);
    foreach (entry : g.location_deny) if (path_deny_match(entry, path)) return false;
    if (g.all) return true;
    foreach (entry : g.location_allow) if (path_match(entry, path)) return true;
    return g_runtime.perms.prompt && !g_runtime.perms.locked && ask(p, path, -1);
}

// ---- revoking ----

fn void revoke(Perm p, String item) {
    Grant* g = grant(p);
    if (!item.len) {
        g.all = false;
        g.allow.clear();
        g.location_allow.clear();
        return;
    }
    g.deny.push((p == NET ? item.to_lower_tcopy() : item).copy(mem));
    if (p == READ || p == WRITE) g.location_deny.push(item.copy(mem));
}

// ---- paths ----

extern fn ZString realpath(ZString path, char* resolved);

fn String basename(String path) {
    sz? slash = path.rindex_of_char('/');
    if (catch slash) return path;
    return path[slash + 1..];
}

// Absolute and lexically normalised, in tmem.
fn String absolute(String path, String base = "") {
    String p = path;
    if (!p.starts_with("/")) {
        String b = base.len ? base : (String)(path::tcwd() ?? (Path)"/");
        p = string::tformat("%s/%s", b, p);
    }
    List{String} parts;
    parts.tinit();
    foreach (seg : p.tsplit("/")) {
        if (seg == "" || seg == ".") continue;
        if (seg == "..") {
            if (parts.len()) (void)parts.pop();
            continue;
        }
        parts.push(seg);
    }
    if (!parts.len()) return "/";
    DString out = dstring::temp();
    foreach (s : parts) {
        out.append('/');
        out.append(s);
    }
    return out.str_view();
}

// The real path: symlinks resolved for the part that exists, the rest
// appended lexically. In tmem.
fn String canonical(String path, String base = "") {
    return canonical_absolute(absolute(path, base));
}

// Internal callers may reuse an already-normalized absolute path.
fn String canonical_absolute(String abs) {
    // realpath would drop everything from a NUL on; keep it for query to refuse.
    if (has_nul(abs)) return abs;
    String quick = canonical_cached(abs);
    if (quick.len) return quick;
    return canonical_slow(abs);
}

// A few recently resolved directories, trusted for DIR_TTL_NS, so a hot path
// pays one lstat for its leaf instead of a realpath over every component.
// A leaf that is a symlink always takes the full resolution.
const ulong DIR_TTL_NS = 1_000_000_000;

struct DirEntry {
    String dir;
    String real;
    ulong stamp;
}


fn String canonical_cached(String abs) {
    sz slash = abs.rindex_of_char('/') ?? -1;
    if (slash <= 0) return "";
    String dir  = abs[:slash];
    String leaf = abs[slash + 1..];
    // The cache keeps the leaf as typed. A name outside ASCII may be stored
    // in another Unicode form; let realpath find the one on disk.
    foreach (c : leaf) if (c >= 0x80) return "";
    ulong now   = monotonic_ns();
    foreach (&e : g_runtime.dirs) {
        if (!e.dir.len || e.dir != dir || now - e.stamp > DIR_TTL_NS) continue;
        String full = e.real == dir ? abs : string::tformat("%s/%s", e.real, leaf);
        libc::Stat st;
        if (libc::lstat(full.zstr_tcopy(), &st) != 0) return libc::errno() == Errno.ENOENT ? full : "";
        return (st.st_mode & libc::S_IFMT) == 0o120000 ? "" : full;
    }
    return "";
}

fn void remember_dir(String dir, String real) {
    DirEntry* e = &g_runtime.dirs[g_runtime.dir_next++ % g_runtime.dirs.len];
    if (e.dir.len) {
        free(e.dir.ptr);
        free(e.real.ptr);
    }
    *e = { dir.copy(mem), real.copy(mem), monotonic_ns() };
}

fn String canonical_slow(String abs) {
    String head = abs;
    String tail = "";
    while (true) {
        char[4096] buf;
        if (realpath(head.zstr_tcopy(), &buf)) {
            String real = ((ZString)&buf).str_view();
            if (!tail.len) {
                sz cut = abs.rindex_of_char('/') ?? -1;
                if (cut > 0) {
                    char[4096] dbuf;
                    String parent = abs[:cut];
                    if (realpath(parent.zstr_tcopy(), &dbuf)) remember_dir(parent, ((ZString)&dbuf).str_view());
                }
                return real.tcopy();
            }
            return string::tformat("%s/%s", real == "/" ? "" : real, tail);
        }
        if (head == "/") return abs;
        sz slash   = head.rindex_of_char('/') ?? 0;
        String seg = head[slash + 1..];
        tail = tail.len ? string::tformat("%s/%s", seg, tail) : seg;
        head = slash ? head[:slash] : "/";
    }
}

// ---- configuration ----

// --allow-<perm>[=a,b], --deny-<perm>=a,b, -A / --allow-all, --no-prompt.
// Returns false for an argument that is not a permission flag.
fn bool? parse_perm_flag(String arg) {
    if (arg == "-A" || arg == "--allow-all") {
        foreach (&g : g_runtime.perms.grants) g.all = true;
        return true;
    }
    if (arg == "--no-prompt") {
        g_runtime.perms.prompt = false;
        return true;
    }
    if (arg == "--prompt") {
        g_runtime.perms.prompt = true;
        return true;
    }
    bool deny = arg.starts_with("--deny-");
    if (!deny && !arg.starts_with("--allow-")) return false;
    String rest   = arg[deny ? 7 : 8..];
    String name   = rest;
    String list   = "";
    bool has_list = false;
    if (try eq = rest.index_of_char('=')) {
        name = rest[:eq];
        list = rest[eq + 1..];
        has_list = true;
    }
    Perm p   = perm_named(name) ?? BAD_FLAG~!;
    Grant* g = grant(p);
    if (!has_list) {
        if (deny) return BAD_FLAG~;
        g.all = true;
        return true;
    }
    foreach (item : list.tsplit(",")) {
        if (!item.len) continue;
        add_entry(p, deny ? &g.deny : &g.allow, item, "");
    }
    return true;
}

faultdef BAD_FLAG, BAD_CONFIG;

fn Perm? perm_named(String name) {
    foreach (p : Perm::values) if (p.name == name) return p;
    return BAD_FLAG~;
}

fn void add_entry(Perm p, List{String}* list, String item, String base) {
    String e = p == NET ? item.to_lower_tcopy() : item;
    if (p == RUN && item.contains("/")) e = absolute(item, base);
    if (p == READ || p == WRITE) {
        Grant* g                = grant(p);
        List{String}* locations = list == &g.deny ? &g.location_deny : &g.location_allow;
        locations.push(absolute(item, base).copy(mem));
        e = canonical(item, base);
    }
    list.push(e.copy(mem));
}

// [permissions] from boomkat.toml: `prompt = bool`, and for each category
// `true`, `false` or a list of entries. Relative paths are taken from the
// file's directory.
fn void? load_config(String file_path) {
    char[] src  = file::load_temp(file_path)!;
    String base = absolute(file_path);
    base = base[:base.rindex_of_char('/') ?? 0];
    if (!base.len) base = "/";
    Toml t = toml_parse((String)src)!;
    foreach (kv : t.entries) {
        if (kv.table != "permissions") continue;
        if (kv.key == "prompt") {
            g_runtime.perms.prompt = kv.value.flag;
            continue;
        }
        Perm? p = perm_named(kv.key);
        if (catch p) return BAD_CONFIG~;
        Grant* g = grant(p);
        switch (kv.value.kind) {
            case BOOL: g.all = kv.value.flag;
            case LIST: foreach (item : kv.value.list) add_entry(p, &g.allow, item, base);
            default: return BAD_CONFIG~;
        }
    }
}
