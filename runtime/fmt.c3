// `bkr fmt [--check] [paths...]`: format JS, TS, JSX/TSX and CSS in place.
// Directories are walked, skipping dot entries, node_modules and vendor.
module bkr::fmt;

import std::io;
import std::io::file;
import std::io::path;
import std::collections::list;

fn int run(String[] args) {
    bool check;
    List{String} given;
    given.init(mem);
    foreach (a : args) {
        if (a == "--check") {
            check = true;
        } else if (a.starts_with("-")) {
            io::eprintfn("usage: bkr fmt [--check] [paths...]");
            return 2;
        } else {
            given.push(a);
        }
    }
    if (given.is_empty()) given.push(".");
    int changed;
    int failed;
    foreach (p : given) {
        if (file::is_dir(p)) {
            walk(p, check, &changed, &failed);
        } else if (!format_file(p, check, &changed, true)) {
            failed++;
        }
    }
    if (failed) return 2;
    return check && changed ? 1 : 0;
}

fn void walk(String dir, bool check, int* changed, int* failed) {
    PathList? entries = path::ls(mem, (Path)dir);
    if (catch entries) {
        io::eprintfn("error: cannot list %s", dir);
        (*failed)++;
        return;
    }
    foreach (e : entries) {
        String name = (String)e;
        if (name.starts_with(".") || name == "node_modules" || name == "vendor") continue;
        String full = string::format(mem, "%s/%s", dir == "." ? "" : dir, name);
        if (dir == ".") full = name;
        if (file::is_dir(full)) {
            walk(full, check, changed, failed);
        } else if (!format_file(full, check, changed, false)) {
            (*failed)++;
        }
    }
}

// Format one file. Files of other kinds are skipped, with a warning when named.
fn bool format_file(String name, bool check, int* changed, bool named) {
    String ext = name[name.rindex_of_char('.') ?? name.len..];
    bool css = ext == ".css";
    bool jsx = ext == ".jsx" || ext == ".tsx";
    if (!css && !jsx && !one_of(ext, { ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts" })) {
        if (named) io::eprintfn("skipping %s: not JS, TS or CSS", name);
        return true;
    }
    char[]? data = file::load(mem, name);
    if (catch data) {
        io::eprintfn("error: cannot read %s", name);
        return false;
    }
    String src = (String)data;
    String formatted = css ? format_css(src) : format_js(src, jsx);
    if (formatted == src) return true;
    (*changed)++;
    io::printn(name);
    if (check) return true;
    if (catch file::save(name, formatted)) {
        io::eprintfn("error: cannot write %s", name);
        return false;
    }
    return true;
}

// Append `n` tabs.
fn void DString.tabs(&self, int n) => self.append_char_repeat('\t', (sz)n);

// Drop whitespace at the end of the output.
fn void trim_trailing(DString* out) {
    String s = out.str_view();
    sz n = s.len;
    while (n > 0 && is_ws(s[n - 1])) n--;
    out.chop(n);
}

// The whitespace that starts the source line containing `at`.
fn String line_indent_of(String s, sz at) {
    sz start = at;
    while (start > 0 && s[start - 1] != '\n') start--;
    sz end = start;
    while (end < at && (s[end] == ' ' || s[end] == '\t')) end++;
    return s[start:end - start];
}

// Append multi-line `text`, moving its later lines from `old_indent` to `depth` tabs.
fn void append_reindented(DString* out, String text, String old_indent, int depth) {
    bool first = true;
    foreach (line : text.tsplit("\n")) {
        if (!first) {
            out.append_char('\n');
            if (line.len > 0 && line.trim().len > 0) {
                if (line.starts_with(old_indent)) line = line[old_indent.len..];
                out.tabs(depth);
            }
        }
        first = false;
        out.append(line);
    }
}
