// The process module: arguments, environment, exit, and child processes.
module bkr;

import boomkat;
import std::io;
import std::collections::list;
import std::os::posix;
import std::os::darwin;
import libc;

extern fn CInt bkr_spawn(CInt* pid, ZString path, ZString* argv, ZString* envp, ZString cwd, CInt* child, CUInt null_mask);
extern fn CInt access(ZString path, CInt mode);
const CInt X_OK = 1;

// The PATH bkr started with. Programs are found on it rather than on the
// current one: a script allowed to set PATH must not choose the program a
// grant by name runs. Set in main() before any thread starts.
String g_startup_path;

faultdef NO_PROGRAM;

// The absolute path of the program `cmd` names: a path against the child's
// working directory, a bare name on the startup PATH.
fn String? resolve_program(String cmd, String cwd) {
    if (cmd.contains("/")) return absolute(cmd, cwd.len ? absolute(cwd) : "");
    foreach (dir : g_startup_path.tsplit(":")) {
        if (!dir.len) continue;
        String full = absolute(cmd, absolute(dir));
        libc::Stat st;
        if (libc::stat(full.zstr_tcopy(), &st) != 0 || (st.st_mode & libc::S_IFMT) != libc::S_IFREG) continue;
        if (access(full.zstr_tcopy(), X_OK) == 0) return full;
    }
    return NO_PROGRAM~;
}

// A bare name runs under a grant for that name or for the path it resolves
// to; a path only under a grant for the path. Deny rules see both.
fn bool check_run(String cmd, String program) {
    Grant* g = grant(RUN);
    if (has_nul(cmd) || g.denies(RUN, cmd, -1) || g.denies(RUN, program, -1)) return false;
    if (!cmd.contains("/") && g.allows(RUN, cmd, -1)) return true;
    return check(RUN, program);
}

const CInt F_SETFD    = 2;
const CInt FD_CLOEXEC = 1;

// ---- environment ----

fn void js_env_get(JsCtx ctx, void* udata) {
    @pool() {
        String name = ctx.arg(0).as_string() ?? "";
        if (!check_env(name)) {
            ctx.throw_coded(
                "PERMISSION_DENIED",
                string::tformat("env access to \"%s\" denied; run with --allow-env", name)
            );
            return;
        }
        ZString v = libc::getenv(name.zstr_tcopy());
        if (v) ctx.ret_string(v.str_view());
    };
}

fn void js_env_set(JsCtx ctx, void* udata) {
    @pool() {
        String name = ctx.arg(0).as_string() ?? "";
        if (!check_env(name)) {
            ctx.throw_coded(
                "PERMISSION_DENIED",
                string::tformat("env access to \"%s\" denied; run with --allow-env", name)
            );
            return;
        }
        // Children inherit this environment, loader variables included.
        if (loader_var(name) && !grant(RUN).all) {
            ctx.throw_coded("PERMISSION_DENIED", string::tformat("setting %s needs --allow-run without a list", name));
            return;
        }
        String value = ctx.arg(1).as_string() ?? "";
        libc::setenv(name.zstr_tcopy(), value.zstr_tcopy(), 1);
    };
}

fn void js_env_delete(JsCtx ctx, void* udata) {
    @pool() {
        String name = ctx.arg(0).as_string() ?? "";
        if (!check_env(name)) {
            ctx.throw_coded(
                "PERMISSION_DENIED",
                string::tformat("env access to \"%s\" denied; run with --allow-env", name)
            );
            return;
        }
        libc::unsetenv(name.zstr_tcopy());
    };
}

// Whole environment as "K=V\n" lines; needs an unrestricted env grant.
fn void js_env_all(JsCtx ctx, void* udata) {
    @pool() {
        if (!check_env("*")) {
            ctx.throw_coded("PERMISSION_DENIED", "env access to the whole environment denied; run with --allow-env");
            return;
        }
        DString out = dstring::temp();
        // NUL-terminated: a C string cannot hold one, while a value may hold "\n".
        for (ZString* e = environment(); *e; e++) {
            out.append((*e).str_view());
            out.append('\0');
        }
        ctx.ret_string(out.str_view());
    };
}

fn void js_args(JsCtx ctx, void* udata) {
    @pool() {
        DString out = dstring::temp();
        foreach (a : g_runtime.args) {
            out.append(a);
            out.append('\0');
        }
        ctx.ret_string(out.str_view());
    };
}

fn void js_main(JsCtx ctx, void* udata) => ctx.ret_string(g_runtime.main);

fn void js_pid(JsCtx ctx, void* udata) => ctx.ret_number(posix::getpid());

// The running binary, so scripts can start another bkr.
fn void js_exec_path(JsCtx ctx, void* udata) {
    char[1024] raw;
    $if env::DARWIN:
        uint size = raw.len;
        if (darwin::darwin_NSGetExecutablePath(&raw, &size) != 0) raw[0] = 0;
    $else
        raw[..] = 0;
        mem::copy(&raw, "/proc/self/exe", 14);
    $endif
    char[1024] real;
    if (!raw[0] || !realpath((ZString)&raw, &real)) {
        ctx.ret_string("");
        return;
    }
    ctx.ret_string(((ZString)&real).str_view());
}

fn void js_exit(JsCtx ctx, void* udata) {
    g_runtime.exit_code = ctx.arg(0).as_int(0);
    exit_now();
}

// ---- children ----

struct WaitTask {
    inline Task task;
    uint op;
    CInt pid;
    CInt status;
    CInt err;
}

fn void wait_work(Task* t) {
    WaitTask* w = (WaitTask*)t;
    while (posix::waitpid(w.pid, &w.status, 0) < 0) {
        if (libc::errno() == Errno.EINTR) continue;
        w.err = libc::errno();
        return;
    }
}

// run_inherit(argv) runs a child on this terminal and environment, and waits
// for it. Used by `bkr test --watch`, which needs no grant of its own.
fn void run_inherit(String[] argv) {
    @pool() {
        List{ZString} list;
        list.tinit();
        foreach (a : argv) list.push(a.zstr_tcopy());
        list.push(null);
        CInt pid;
        if (posix::spawnp(&pid, (char*)list.entries[0], null, null, list.entries, environment())) {
            io::eprintfn("error: cannot run %s", argv[0]);
            return;
        }
        CInt status;
        while (posix::waitpid(pid, &status, 0) < 0) {
            if (libc::errno() != Errno.EINTR) return;
        }
    };
}

fn bool is_child(CInt pid) {
    foreach (c : g_runtime.children) if (c == pid) return true;
    return false;
}

fn void forget_child(CInt pid) {
    foreach (i, c : g_runtime.children) {
        if (c != pid) continue;
        g_runtime.children.remove_at(i);
        return;
    }
}

fn void wait_done(Task* t) {
    WaitTask* w = (WaitTask*)t;
    defer free(w);
    // Reaped: the pid may now go to another process.
    if (!w.err) forget_child(w.pid);
    if (w.err) {
        reject_errno(w.op, w.err, "wait");
        return;
    }
    int code = posix::wIFEXITED(w.status) ? posix::wEXITSTATUS(w.status) : -posix::wTERMSIG(w.status);
    resolve_number(w.op, code);
}

// wait(op, pid) -> exit code, or minus the signal that ended it. Only for a
// child this runtime spawned.
fn void js_wait(JsCtx ctx, void* udata) {
    uint op = ctx.arg(0).id();
    CInt pid = ctx.arg(1).as_int(0);
    if (!is_child(pid)) {
        reject(op, "ECHILD", "not a child of this runtime");
        return;
    }
    WaitTask* w = mem::new(WaitTask);
    *w = { .task = { .work = &wait_work, .done = &wait_done }, .op = op, .pid = pid };
    submit(w);
}

// kill(pid, signal) -> whether it was sent. Only a child this runtime spawned
// and has not reaped: any other pid could belong to anything.
fn void js_kill(JsCtx ctx, void* udata) {
    CInt pid = ctx.arg(0).as_int(0);
    ctx.ret_bool(is_child(pid) && posix::kill(pid, ctx.arg(1).as_int(15)) == 0);
}

// Variables that make the dynamic loader run code in the child: with one of
// them, a grant for a single program would be a grant for any code at all.
fn bool loader_var(String name) => name.starts_with("LD_") || name.starts_with("DYLD_");

faultdef BAD_STRINGS;

// A dense JS array of strings as C strings, in tmem. A string may not hold a
// NUL, which the C side would read as its end.
fn ZString[]? c_strings(JsArg arg) {
    if (!arg.tv.is_object() || ((HObject*)arg.tv.get_heapptr()).get_class() != ARRAY) return BAD_STRINGS~;
    HObject* list = arg.tv.get_heapptr();
    uint n        = *list.array_len_ptr();
    if (n > 65536) return BAD_STRINGS~;
    ZString[] out = mem::temp_array(ZString, n);
    for (uint i = 0; i < n; i++) {
        JsArg item = { .tv = list.get_array_idx(i) ?? (TVal) { } };
        if (!item.is_string()) return BAD_STRINGS~;
        String s = item.as_string()!;
        if (has_nul(s)) return BAD_STRINGS~;
        out[i] = s.zstr_tcopy();
    }
    return out;
}

// spawn(command, [arg...], [key, value, ...] or undefined, cwd or "", "ppp")
// -> "pid in out err". Without env the child inherits this environment.
// stdio is one char per stream: p piped, i inherited, n null.
fn void js_spawn(JsCtx ctx, void* udata) {
    @pool() {
        String cmd   = ctx.arg(0).as_string() ?? "";
        String cwd   = ctx.arg(3).as_string() ?? "";
        String stdio = ctx.arg(4).as_string() ?? "iii";
        if (has_nul(cmd) || has_nul(cwd)) return ctx.throw_error(TYPE, "command and cwd may not contain NUL");
        String? found = resolve_program(cmd, cwd);
        if (catch found) {
            // Only a granted name learns whether the program exists.
            if (query(RUN, cmd) != GRANTED) {
                return ctx.throw_coded("PERMISSION_DENIED", string::tformat("run access to \"%s\" denied; run with --allow-run", cmd));
            }
            return ctx.throw_coded("ENOENT", string::tformat("%s: command not found", cmd));
        }
        String program = found;
        if (!check_run(cmd, program)) {
            ctx.throw_coded(
                "PERMISSION_DENIED",
                cmd == program
                    ? string::tformat("run access to \"%s\" denied; run with --allow-run", cmd)
                    : string::tformat("run access to \"%s\" (%s) denied; run with --allow-run", cmd, program)
            );
            return;
        }
        ZString[]? args = c_strings(ctx.arg(1));
        if (catch args) return ctx.throw_error(TYPE, "args must be strings without NUL");
        List{ZString} argv;
        argv.tinit();
        argv.push(cmd.zstr_tcopy());
        foreach (a : args) argv.push(a);
        argv.push(null);
        bool inherit_env = ctx.arg(2).is_undefined();
        List{ZString} envp;
        envp.tinit();
        if (!inherit_env) {
            ZString[]? listed = c_strings(ctx.arg(2));
            if (catch listed) return ctx.throw_error(TYPE, "env must map names to strings without NUL");
            ZString[] pairs = listed;
            if (pairs.len % 2) return ctx.throw_error(TYPE, "env must map names to strings without NUL");
            for (usz i = 0; i < pairs.len; i += 2) {
                String key = pairs[i].str_view();
                if (!key.len || @ok(key.index_of_char('='))) return ctx.throw_error(TYPE, string::tformat("invalid env name \"%s\"", key));
                if (loader_var(key) && !grant(RUN).all) {
                    return ctx.throw_coded("PERMISSION_DENIED", string::tformat("passing %s needs --allow-run without a list", key));
                }
                envp.push(string::tformat("%s=%s", key, pairs[i + 1]).zstr_tcopy());
            }
            envp.push(null);
        }
        CInt[3] parent = { -1, -1, -1 };
        CInt[3] child  = { -1, -1, -1 };
        CUInt null_mask = 0;
        defer {
            for (int i = 0; i < 3; i++) {
                if (child[i] >= 0) libc::close(child[i]);
                if (parent[i] >= 0) libc::close(parent[i]);
            }
        }
        for (int i = 0; i < 3; i++) {
            char mode = i < stdio.len ? stdio[i] : 'i';
            if (mode == 'i') continue;
            if (mode == 'n') {
                null_mask |= (CUInt)1 << i;
                continue;
            }
            CInt[2] fds;
            if (posix::pipe(&fds) != 0) {
                ctx.throw_coded(errno_code(libc::errno()), "pipe");
                return;
            }
            parent[i] = i == 0 ? fds[1] : fds[0];
            child[i] = i == 0 ? fds[0] : fds[1];
            if (libc::fcntl(parent[i], F_SETFD, FD_CLOEXEC) < 0 ||
                libc::fcntl(child[i], F_SETFD, FD_CLOEXEC) < 0) {
                ctx.throw_coded(errno_code(libc::errno()), "fcntl");
                return;
            }
        }
        CInt pid;
        CInt rc = bkr_spawn(
            &pid,
            program.zstr_tcopy(),
            argv.entries,
            inherit_env ? environment() : envp.entries,
            cwd.len ? cwd.zstr_tcopy() : null,
            &child,
            null_mask
        );
        if (rc) {
            ctx.throw_coded(errno_code(rc), string::tformat("%s: %s", cmd, errno_text(rc)));
            return;
        }
        g_runtime.children.push(pid);
        DString out = dstring::temp();
        out.appendf("%d", pid);
        for (int i = 0; i < 3; i++) {
            if (parent[i] < 0) {
                out.append(" -1");
                continue;
            }
            Res* r = res_new(PIPE);
            r.fd = parent[i];
            parent[i] = -1;
            r.pid = pid;
            out.appendf(" %d", r.rid);
        }
        ctx.ret_string(out.str_view());
    };
}

const Native[] PROC_NATIVES = {
    { "envGet", &js_env_get, 1 },
    { "envSet", &js_env_set, 2 },
    { "envDelete", &js_env_delete, 1 },
    { "envAll", &js_env_all, 0 },
    { "args", &js_args, 0 },
    { "mainPath", &js_main, 0 },
    { "execPath", &js_exec_path, 0 },
    { "pid", &js_pid, 0 },
    { "exit", &js_exit, 1 },
    { "wait", &js_wait, 2 },
    { "kill", &js_kill, 2 },
    { "spawn", &js_spawn, 5 },
};
