// CSS formatter for `bkr fmt`. It re-indents and normalizes spacing, keeps
// comments, and keeps the author's choice of one-line or multi-line blocks.
module bkr::fmt;

import std::core::string;

enum CssMode { VALUE, SELECTOR, AT }

struct Css {
    String src;
    sz pos;
    DString out;
}

fn String format_css(String src) {
    Css c = { .src = src };
    c.out.init(mem);
    c.items(0, false);
    // A stray `}` stops the item loop; keep whatever follows untouched.
    if (c.pos < src.len) c.out.append(src[c.pos..]);
    trim_trailing(&c.out);
    c.out.append_char('\n');
    return c.out.str_view();
}

fn sz skip_string(String s, sz i) {
    char q = s[i++];
    while (i < s.len && s[i] != q && s[i] != '\n') {
        if (s[i] == '\\') i++;
        i++;
    }
    return i < s.len ? i + 1 : s.len;
}

fn sz skip_block_comment(String s, sz i) {
    for (i += 2; i + 1 < s.len; i++) {
        if (s[i] == '*' && s[i + 1] == '/') return i + 2;
    }
    return s.len;
}

fn bool is_ws(char c) => c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';

fn bool css_at_comment(String s, sz i) => i + 1 < s.len && s[i] == '/' && s[i + 1] == '*';

// Index of the first `{`, `;` or `}` outside strings, comments and parentheses.
fn sz css_segment_end(String s, sz i) {
    int parens;
    while (i < s.len) {
        char c = s[i];
        if (c == '"' || c == '\'') { i = skip_string(s, i); continue; }
        if (css_at_comment(s, i)) { i = skip_block_comment(s, i); continue; }
        if (c == '(') parens++;
        if (c == ')' && parens > 0) parens--;
        if (parens == 0 && (c == '{' || c == ';' || c == '}')) return i;
        i++;
    }
    return s.len;
}

// Index of the `}` matching the `{` at `open`.
fn sz css_block_end(String s, sz open) {
    int depth;
    sz i = open;
    while (i < s.len) {
        char c = s[i];
        if (c == '"' || c == '\'') { i = skip_string(s, i); continue; }
        if (css_at_comment(s, i)) { i = skip_block_comment(s, i); continue; }
        if (c == '{') depth++;
        if (c == '}' && --depth == 0) return i;
        i++;
    }
    return s.len;
}

// Skip whitespace and return how many line breaks it held.
fn int Css.skip_ws(&self) {
    int nl;
    while (self.pos < self.src.len && is_ws(self.src[self.pos])) {
        if (self.src[self.pos] == '\n') nl++;
        self.pos++;
    }
    return nl;
}

fn void Css.comment(&self, int depth) {
    sz end = skip_block_comment(self.src, self.pos);
    append_reindented(&self.out, self.src[self.pos:end - self.pos], line_indent_of(self.src, self.pos), depth);
    self.pos = end;
}

// The statements of one block, up to and including its `}`.
fn void Css.items(&self, int depth, bool flat) {
    bool first = true;
    while (true) {
        int nl = self.skip_ws();
        if (self.pos >= self.src.len) return;
        String s = self.src;
        char c = s[self.pos];
        if (c == '}') {
            if (depth > 0) self.pos++;
            return;
        }
        if (c == ';') {
            self.pos++;
            continue;
        }
        if (flat) {
            if (!first) self.out.append_char(' ');
        } else if (!first && nl == 0) {
            // Statements the author put on one line stay on one line.
            self.out.append_char(' ');
        } else {
            if (!first) self.out.append(nl > 1 ? "\n\n" : "\n");
            self.out.tabs(depth);
        }
        first = false;
        if (css_at_comment(s, self.pos)) {
            self.comment(depth);
            continue;
        }
        sz end = css_segment_end(s, self.pos);
        String text = s[self.pos:end - self.pos].trim();
        if (end < s.len && s[end] == '{') {
            self.norm(text, text.starts_with("@") ? AT : SELECTOR, depth, flat);
            sz close = css_block_end(s, end);
            bool one_line = flat || !s[end:close - end].contains("\n");
            self.pos = end + 1;
            sz mark = self.out.len();
            if (one_line) {
                self.out.append(" { ");
                self.items(depth + 1, true);
                if (self.out.len() == mark + 3) {
                    self.out.chop(mark);
                    self.out.append(" {}");
                } else {
                    self.out.append(" }");
                }
            } else {
                self.out.append(" {\n");
                self.items(depth + 1, false);
                if (self.out.len() == mark + 3) {
                    self.out.chop(mark);
                    self.out.append(" {}");
                } else {
                    self.out.append_char('\n');
                    self.out.tabs(depth);
                    self.out.append_char('}');
                }
            }
        } else {
            self.declaration(text, depth, flat);
            self.out.append_char(';');
            self.pos = end < s.len && s[end] == ';' ? end + 1 : end;
        }
    }
}

fn void Css.declaration(&self, String text, int depth, bool flat) {
    if (text.starts_with("@")) {
        self.norm(text, AT, depth, flat);
        return;
    }
    sz colon = text.len;
    for (sz i = 0; i < text.len; i++) {
        char c = text[i];
        if (c == '"' || c == '\'') { i = skip_string(text, i) - 1; continue; }
        if (c == ':') { colon = i; break; }
    }
    if (colon == text.len) {
        self.norm(text, VALUE, depth, flat);
        return;
    }
    self.out.append(text[:colon].trim());
    self.out.append_char(':');
    String value = text[colon + 1..].trim();
    if (value.len == 0) return;
    // A value that starts on the next line (a long grid template, say) keeps that.
    String gap = text[colon + 1..];
    bool wrapped = !flat && gap[:gap.len - gap.trim_left().len].contains("\n");
    if (wrapped) {
        self.out.append_char('\n');
        self.out.tabs(depth + 1);
    } else {
        self.out.append_char(' ');
    }
    self.norm(value, VALUE, depth, flat);
}

// Whether the ':' at t[i] ends a media/container feature name, as in
// "(min-width: 600px)": only an identifier may sit between it and the '('.
// Pseudo-classes such as selector(:focus-visible) or (.card:hover) don't.
fn bool feature_colon(String t, sz i) {
    sz j = i;
    while (j > 0 && is_ws(t[j - 1])) j--;
    sz end = j;
    while (j > 0 && (t[j - 1].is_alnum() || t[j - 1] == '-' || t[j - 1] == '_')) j--;
    if (j == end) return false;
    while (j > 0 && is_ws(t[j - 1])) j--;
    return j > 0 && t[j - 1] == '(';
}

// Copy `t` with whitespace collapsed and commas, combinators and media
// feature colons spaced. Strings, comments and url() go through as they are.
fn void Css.norm(&self, String t, CssMode mode, int depth, bool flat) {
    DString* out = &self.out;
    int nest;
    bool started;
    // What to put before the next character: 0 nothing, ' ' a space, '\n' a line break.
    char pending;
    for (sz i = 0; i < t.len;) {
        char c = t[i];
        if (is_ws(c)) {
            bool br = false;
            while (i < t.len && is_ws(t[i])) br |= t[i++] == '\n';
            if (br && mode == VALUE && !flat) {
                pending = '\n';
            } else if (pending == 0) {
                pending = ' ';
            }
            continue;
        }
        bool top = nest == 0;
        if (c == ',' || c == ')' || (c == ':' && mode == AT && !top && feature_colon(t, i))) {
            if (c == ')') nest--;
            out.append_char(c);
            i++;
            if (c == ',' && top && mode == SELECTOR) {
                pending = ' ';
                // A selector list breaks where the author broke it.
                sz j = i;
                while (j < t.len && is_ws(t[j]) && t[j] != '\n') j++;
                if (!flat && j < t.len && t[j] == '\n') {
                    out.append_char('\n');
                    out.tabs(depth);
                    pending = 0;
                    while (i < t.len && is_ws(t[i])) i++;
                }
            } else {
                pending = c == ')' ? 0 : ' ';
            }
            continue;
        }
        if (mode == SELECTOR && top && (c == '>' || c == '+' || c == '~')) {
            if (started) out.append_char(' ');
            out.append_char(c);
            pending = ' ';
            i++;
            continue;
        }
        if (started && pending != 0 && c != ')') {
            if (pending == '\n') {
                out.append_char('\n');
                out.tabs(depth + 1);
            } else {
                out.append_char(' ');
            }
        }
        pending = 0;
        started = true;
        sz end = i + 1;
        if (c == '"' || c == '\'') {
            end = skip_string(t, i);
        } else if (css_at_comment(t, i)) {
            end = skip_block_comment(t, i);
        } else if (c == '(' || c == '[') {
            nest++;
            // url() is copied whole: unquoted URLs can hold anything.
            if (c == '(' && i >= 3 && t[i - 3:3] == "url") {
                while (end < t.len && t[end] != ')') end++;
                nest--;
                if (end < t.len) end++;
            }
            if (c == '[') {
                while (end < t.len && t[end] != ']') end++;
                nest--;
                if (end < t.len) end++;
            }
            if (end == i + 1 && c == '(') {
                // An open parenthesis eats the space after it.
                out.append_char(c);
                i++;
                while (i < t.len && is_ws(t[i])) i++;
                continue;
            }
        }
        out.append(t[i:end - i]);
        i = end;
    }
}
