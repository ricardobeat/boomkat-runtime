// JavaScript/TypeScript formatter for `bkr fmt`, in the manner of gofmt: it
// keeps the author's line breaks and only re-indents and fixes spacing.
// JSX elements, template literals, strings and regexes are copied as they are
// (JSX and comments are shifted with their line).
module bkr::fmt;

import std::collections::list;

enum TokKind : char { WORD, PUNCT, STR, TMPL, REGEX, LINE_COMMENT, BLOCK_COMMENT, JSX }

struct Tok {
    TokKind kind;
    sz start;
    sz end;
    // Line breaks and whether any whitespace came before the token.
    int nl;
    bool sp;
    // A `)` that closes an if/while/for/with header.
    bool closes_control;
    // A `}` that closes an object literal rather than a block.
    bool closes_object;
}

struct Frame {
    char ch;
    // Indent of the line that opened the bracket, and of the lines inside it.
    int open;
    int inner;
    bool in_case;
    // A `(` after if/for/while: a body without braces follows its `)`.
    bool control;
    // The output line it was opened on.
    int line;
}

const String[] PUNCTS = {
    ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
    "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=",
    "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>",
};

// Words after which `/` starts a regex and `<` may start JSX.
const String[] EXPR_KEYWORDS = {
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw",
    "case", "do", "else", "yield", "await",
};

const String[] CONTROL = { "if", "for", "while", "switch", "catch", "with" };

// Always spaced on both sides.
const String[] SPACED = {
    "=", "==", "===", "!=", "!==", "=>", "+=", "-=", "*=", "/=", "%=", "**=", "&&=",
    "||=", "??=", "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&", "||", "??", "<=", ">=",
};

// A line starting with one of these continues the previous line.
const String[] LEADING_CONT = { ".", "?.", "?", ":", "&&", "||", "??", "|", "&" };

// A line ending with one of these is continued by the next.
const String[] TRAILING_CONT = {
    "=", "+=", "-=", "*=", "/=", "%=", "**=", "&&=", "||=", "??=", "&=", "|=", "^=",
    "==", "===", "!=", "!==", "&&", "||", "??", "?", ":", "=>", "+", "-", "*", "/", "%",
    "|", "&",
};

fn bool one_of(String s, String[] list) {
    foreach (l : list) if (l == s) return true;
    return false;
}

fn bool is_word_char(char c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '$' || c == '#' || c >= 0x80;

fn bool is_digit(char c) => c >= '0' && c <= '9';

fn bool is_letter(char c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '$';

// ---------------------------------------------------------------------------
// Skipping the parts that are copied whole

fn sz skip_line(String s, sz i) {
    while (i < s.len && s[i] != '\n') i++;
    return i;
}

// From the opening `/` of a regex literal to past its flags.
fn sz skip_regex(String s, sz i) {
    bool class;
    for (i++; i < s.len && s[i] != '\n'; i++) {
        char d = s[i];
        if (d == '\\') { i++; continue; }
        if (d == '[') class = true;
        if (d == ']') class = false;
        if (d == '/' && !class) { i++; break; }
    }
    while (i < s.len && is_word_char(s[i])) i++;
    return i;
}

fn sz skip_template(String s, sz i) {
    for (i++; i < s.len;) {
        char c = s[i];
        if (c == '\\') { i += 2; continue; }
        if (c == '`') return i + 1;
        if (c == '$' && i + 1 < s.len && s[i + 1] == '{') { i = skip_braces(s, i + 1); continue; }
        i++;
    }
    return s.len;
}

// From a `{` to just past its `}`, through strings, templates, comments and JSX.
fn sz skip_braces(String s, sz i) {
    int depth;
    char last;
    while (i < s.len) {
        char c = s[i];
        switch {
            case c == '{':
                depth++;
            case c == '}':
                if (--depth == 0) return i + 1;
            case c == '"' || c == '\'':
                i = skip_string(s, i);
                last = c;
                continue;
            case c == '`':
                i = skip_template(s, i);
                last = c;
                continue;
            case c == '/' && i + 1 < s.len && s[i + 1] == '/':
                i = skip_line(s, i);
                continue;
            case css_at_comment(s, i):
                i = skip_block_comment(s, i);
                continue;
            case c == '/' && (last == 0 || "(,=?:&|{[!;}".contains_char(last)):
                i = skip_regex(s, i);
                last = '/';
                continue;
            case c == '<' && i + 1 < s.len && (is_letter(s[i + 1]) || s[i + 1] == '>') && (last == 0 || "(,=?:&|{[!>".contains_char(last)):
                i = skip_jsx(s, i);
                last = '>';
                continue;
        }
        if (!is_ws(c)) last = c;
        i++;
    }
    return s.len;
}

fn sz skip_jsx(String s, sz i) {
    i++;
    if (i < s.len && s[i] == '>') return skip_jsx_children(s, i + 1);
    while (i < s.len && (is_word_char(s[i]) || s[i] == '.' || s[i] == ':' || s[i] == '-')) i++;
    while (i < s.len) {
        char c = s[i];
        switch {
            case c == '"' || c == '\'':
                i = skip_string(s, i);
            case c == '{':
                i = skip_braces(s, i);
            case c == '/' && i + 1 < s.len && s[i + 1] == '>':
                return i + 2;
            case c == '>':
                return skip_jsx_children(s, i + 1);
            default:
                i++;
        }
    }
    return s.len;
}

fn sz skip_jsx_children(String s, sz i) {
    while (i < s.len) {
        char c = s[i];
        if (c == '{') {
            i = skip_braces(s, i);
        } else if (c == '<' && i + 1 < s.len && s[i + 1] == '/') {
            while (i < s.len && s[i] != '>') i++;
            return i < s.len ? i + 1 : i;
        } else if (c == '<') {
            i = skip_jsx(s, i);
        } else {
            i++;
        }
    }
    return s.len;
}

// ---------------------------------------------------------------------------
// Tokens

fn String Tok.text(&self, String s) => s[self.start:self.end - self.start];

fn bool Tok.is(&self, String s, String text) => self.kind == PUNCT && self.text(s) == text;

fn bool Tok.is_comment(&self) => self.kind == LINE_COMMENT || self.kind == BLOCK_COMMENT;

// Whether an expression may start after `prev`: decides `/` (regex or division)
// and `<` (JSX or less-than). After a control header's `)` or a block's `}`
// a statement starts; after an object literal's `}` an operator follows.
fn bool expr_may_start(Tok* prev, String s) {
    if (!prev) return true;
    String t = prev.text(s);
    switch (prev.kind) {
        case PUNCT:
            if (t == ")") return prev.closes_control;
            if (t == "}") return !prev.closes_object;
            return !one_of(t, { "]", "++", "--" });
        case WORD: return one_of(t, EXPR_KEYWORDS);
        default: return false;
    }
}

// Whether a `{` after `prev` opens an object literal: it does where an
// expression is expected (after `=`, `(`, `,`, `:`, `return` ...), and opens
// a block after `)`, `=>`, `;`, braces, `else`, `do`, or a class/name.
fn bool opens_object(Tok* prev, String s) {
    if (!prev) return false;
    String t = prev.text(s);
    switch (prev.kind) {
        case PUNCT: return !one_of(t, { ")", ";", "{", "}", "=>", "]", "++", "--" });
        case WORD: return one_of(t, EXPR_KEYWORDS) && !one_of(t, { "else", "do" });
        default: return false;
    }
}

// `<T,>` and `<T extends U>` are type parameters, not JSX.
fn bool looks_like_type_params(String s, sz i) {
    i++;
    while (i < s.len && is_word_char(s[i])) i++;
    while (i < s.len && is_ws(s[i])) i++;
    return i < s.len && (s[i] == ',' || s[i..].starts_with("extends "));
}

fn List{Tok} lex(String s, bool jsx) {
    List{Tok} toks;
    toks.init(mem);
    sz prev_at = -1;
    sz i;
    // For each open `(`: whether it opened a control header.
    List{bool} parens;
    parens.tinit();
    // For each open `{`: whether it opened an object literal.
    List{bool} braces;
    braces.tinit();
    while (true) {
        Tok* prev = prev_at < 0 ? null : &toks[(sz)prev_at];
        Tok t;
        while (i < s.len && is_ws(s[i])) {
            if (s[i] == '\n') t.nl++;
            t.sp = true;
            i++;
        }
        if (i >= s.len) break;
        t.start = i;
        char c = s[i];
        char next = i + 1 < s.len ? s[i + 1] : 0;
        switch {
            case c == '/' && next == '/':
            case c == '#' && next == '!' && i == 0:
                t.kind = LINE_COMMENT;
                i = skip_line(s, i);
            case c == '/' && next == '*':
                t.kind = BLOCK_COMMENT;
                i = skip_block_comment(s, i);
            case c == '"' || c == '\'':
                t.kind = STR;
                i = skip_string(s, i);
            case c == '`':
                t.kind = TMPL;
                i = skip_template(s, i);
            case is_digit(c) || (c == '.' && is_digit(next)):
                t.kind = WORD;
                bool hex = c == '0' && (next == 'x' || next == 'X');
                for (i++; i < s.len; i++) {
                    char d = s[i];
                    if ((d == 'e' || d == 'E') && !hex && i + 1 < s.len && (s[i + 1] == '+' || s[i + 1] == '-')) {
                        i++;
                        continue;
                    }
                    if (!is_word_char(d) && d != '.') break;
                }
            case is_word_char(c):
                t.kind = WORD;
                while (i < s.len && is_word_char(s[i])) i++;
            case c == '/' && expr_may_start(prev, s):
                t.kind = REGEX;
                i = skip_regex(s, i);
            case jsx && c == '<' && (is_letter(next) || next == '>') && expr_may_start(prev, s) && !looks_like_type_params(s, i):
                t.kind = JSX;
                i = skip_jsx(s, i);
            default:
                t.kind = PUNCT;
                sz len = 1;
                foreach (p : PUNCTS) {
                    if (s[i..].starts_with(p)) {
                        len = p.len;
                        break;
                    }
                }
                // `a?.5:b` is a conditional, not optional chaining.
                if (len == 2 && c == '?' && next == '.' && i + 2 < s.len && is_digit(s[i + 2])) len = 1;
                i += len;
        }
        t.end = i;
        if (t.kind == PUNCT && t.end - t.start == 1 && c == '(') {
            parens.push(prev && prev.kind == WORD && one_of(prev.text(s), { "if", "while", "for", "with" }));
        } else if (t.kind == PUNCT && t.end - t.start == 1 && c == ')') {
            t.closes_control = parens.len() ? parens.pop()!! : false;
        } else if (t.kind == PUNCT && t.end - t.start == 1 && c == '{') {
            braces.push(opens_object(prev, s));
        } else if (t.kind == PUNCT && t.end - t.start == 1 && c == '}') {
            t.closes_object = braces.len() ? braces.pop()!! : false;
        }
        toks.push(t);
        if (!t.is_comment()) prev_at = (sz)toks.len() - 1;
    }
    return toks;
}

// ---------------------------------------------------------------------------
// Printing

struct Js {
    String src;
    List{Tok} toks;
    DString out;
    List{Frame} stack;
    // The last token that is not a comment, and whether its line began a case.
    Tok* last;
    bool last_line_case;
    // The indent of that token's line, and whether the token closes an if/for/while header.
    int last_indent;
    int last_line;
    int line;
    // Bracket depth of an open `const`/`let`/`var` list, or -1.
    sz decl_depth;
    bool last_closes_control;
}

// Whether `t` follows a `.`, as in `promise.catch(...)`: then it is a property name.
fn bool Js.after_dot(&self, Tok* t) {
    sz i = t.start;
    while (i > 0 && (self.src[i - 1] == ' ' || self.src[i - 1] == '\t')) i--;
    return i > 0 && self.src[i - 1] == '.';
}

fn bool Js.is_control(&self, Tok* t) => t.kind == WORD && one_of(t.text(self.src), CONTROL) && !self.after_dot(t);

fn String format_js(String src, bool jsx) {
    Js js = { .src = src, .toks = lex(src, jsx), .decl_depth = -1 };
    js.out.init(mem);
    js.stack.init(mem);
    js.print();
    trim_trailing(&js.out);
    js.out.append_char('\n');
    return js.out.str_view();
}

fn bool Js.space(&self, Tok* p, Tok* t) {
    String s = self.src;
    String pt = p.text(s);
    String tt = t.text(s);
    if (t.kind == LINE_COMMENT) return true;
    if (t.kind == BLOCK_COMMENT || p.kind == BLOCK_COMMENT) return t.sp;
    if (p.kind == PUNCT) {
        switch (pt) {
            case "(": case "[": case ".": case "?.": case "...": case "@":
                return false;
            case "{":
                return tt != "}";
            case ",": case ";":
                return !(t.kind == PUNCT && one_of(tt, { ")", "]", ";", "," }));
            case "!": case "~": case "++": case "--":
                return t.sp;
        }
    }
    if (t.kind == PUNCT) {
        switch (tt) {
            case ",": case ";": case ")": case "]": case "?.":
                return false;
            case ".":
                return t.sp && p.kind == WORD && is_digit(pt[0]);
            case "}":
                return pt != "{";
            case "{":
                if (p.kind == WORD || pt == ")") return true;
            case "(":
                if (self.is_control(p)) return true;
        }
    }
    if ((p.kind == PUNCT && one_of(pt, SPACED)) || (t.kind == PUNCT && one_of(tt, SPACED))) return true;
    return t.sp;
}

fn bool Js.continues(&self, Tok* t) {
    Tok* last = self.last;
    if (!last || t.is_comment()) return false;
    String s = self.src;
    // `const a = 1,` continues with the next declarator.
    if (last.is(s, ",")) return self.decl_depth == self.stack.len();
    if (last.kind == PUNCT && one_of(last.text(s), { "(", "[", "{", ";" })) return false;
    // In an if/while condition, `&&` chains line up instead of indenting.
    sz n = self.stack.len();
    bool in_parens = n > 0 && self.stack[n - 1].control;
    String op = t.kind == PUNCT && one_of(t.text(s), LEADING_CONT) ? t.text(s) : "";
    if (!op && last.kind == PUNCT && one_of(last.text(s), TRAILING_CONT)) op = last.text(s);
    if (!op) return false;
    if (in_parens && one_of(op, { "&&", "||", "??" })) return false;
    return !(last.is(s, ":") && self.last_line_case);
}

// The single statement after `if (...)`, `else`, `for (...)` or `while (...)` without braces.
fn bool Js.body_follows(&self, Tok* t) {
    Tok* last = self.last;
    if (!last || t.is_comment() || t.is(self.src, "{")) return false;
    if (self.last_closes_control) return true;
    return last.kind == WORD && (last.text(self.src) == "else" || last.text(self.src) == "do");
}

fn bool Js.starts_case(&self, sz k) {
    Tok* t = &self.toks[k];
    if (t.kind != WORD) return false;
    String w = t.text(self.src);
    if (w == "case") return true;
    return w == "default" && k + 1 < self.toks.len() && self.toks[k + 1].is(self.src, ":");
}

fn int Js.indent_for(&self, sz k) {
    Tok* t = &self.toks[k];
    String s = self.src;
    sz n = self.stack.len();
    if (self.body_follows(t)) return self.last_indent + 1;
    if (n == 0) return self.continues(t) ? 1 : 0;
    Frame* top = &self.stack[n - 1];
    if (t.kind == PUNCT && one_of(t.text(s), { ")", "]", "}" })) return top.open;
    if (self.body_follows(t)) return self.last_indent + 1;
    int indent = top.inner;
    if (top.in_case && !self.starts_case(k)) indent++;
    // A bracket opened on the previous line already indents this one.
    if (self.continues(t) && top.line != self.last_line) indent++;
    return indent;
}

fn void Js.print(&self) {
    String s = self.src;
    int indent;
    String old_indent;
    bool line_case;
    Tok* prev;
    foreach (k, &t : self.toks) {
        if (k == 0 || t.nl > 0) {
            if (k > 0) {
                trim_trailing(&self.out);
                self.out.append_char('\n');
                // At most one blank line, and none just inside brackets.
                bool after_open = prev.kind == PUNCT && one_of(prev.text(s), { "(", "[", "{" });
                bool before_close = t.kind == PUNCT && one_of(t.text(s), { ")", "]", "}" });
                if (t.nl > 1 && !after_open && !before_close) self.out.append_char('\n');
            }
            self.line++;
            line_case = self.starts_case(k);
            if (t.kind == WORD && one_of(t.text(s), { "const", "let", "var", "export" })) {
                Tok* d = t.text(s) == "export" && k + 1 < self.toks.len() ? &self.toks[k + 1] : t;
                if (one_of(d.text(s), { "const", "let", "var" })) self.decl_depth = self.stack.len();
            }
            sz n = self.stack.len();
            if (line_case && n > 0 && self.stack[n - 1].ch == '{') self.stack[n - 1].in_case = true;
            indent = self.indent_for(k);
            old_indent = line_indent_of(s, t.start);
            self.out.tabs(indent);
        } else if (self.space(prev, t)) {
            self.out.append_char(' ');
        }
        String text = t.text(s);
        if (t.kind == JSX) {
            emit_jsx(&self.out, text, indent);
        } else if (t.kind == BLOCK_COMMENT) {
            append_reindented(&self.out, text, old_indent, indent);
        } else {
            self.out.append(text);
        }
        if (t.is(s, ";") && self.decl_depth == self.stack.len()) self.decl_depth = -1;
        bool closes_control;
        if (t.kind == PUNCT && text.len == 1) {
            switch (text[0]) {
                case '(': case '[': case '{':
                    bool control = text[0] == '(' && self.last && self.is_control(self.last);
                    self.stack.push({ .ch = text[0], .open = indent, .inner = indent + 1, .control = control, .line = self.line });
                case ')': case ']': case '}':
                    if (self.stack.len()) closes_control = self.stack.pop()!!.control;
            }
        }
        prev = t;
        if (!t.is_comment()) {
            self.last = t;
            self.last_line_case = line_case;
            self.last_indent = indent;
            self.last_line = self.line;
            self.last_closes_control = closes_control;
        }
    }
}

// ---------------------------------------------------------------------------
// JSX: re-indent an element by tag and bracket nesting. Only the whitespace
// that starts a line changes, which JSX ignores in text anyway.

// 'a' inside a tag's attributes, 'c' among an element's children, or a bracket.
struct JFrame {
    char kind;
    int open;
    int inner;
}

fn void emit_jsx(DString* out, String t, int base) {
    List{JFrame} st;
    st.tinit();
    int line = base;
    char last;
    for (sz i = 0; i < t.len;) {
        char c = t[i];
        sz n = st.len();
        char kind = n ? st[n - 1].kind : 0;
        if (c == '\n') {
            trim_trailing_spaces(out);
            out.append_char('\n');
            i++;
            while (i < t.len && (t[i] == ' ' || t[i] == '\t')) i++;
            if (i >= t.len || t[i] == '\n') continue;
            String rest = t[i..];
            line = n ? st[n - 1].inner : base;
            if (n) {
                bool closes = (kind == 'c' && rest.starts_with("</"))
                    || (kind == 'a' && (rest[0] == '>' || rest.starts_with("/>")))
                    || (kind != 'a' && kind != 'c' && ")]}".contains_char(rest[0]));
                if (closes) line = st[n - 1].open;
            }
            out.tabs(line);
            continue;
        }
        sz end = i + 1;
        switch (kind) {
            case 'a':
                switch {
                    case c == '"' || c == '\'':
                        end = skip_string(t, i);
                    case c == '{':
                        st.push({ '{', line, line + 1 });
                    case c == '/' && i + 1 < t.len && t[i + 1] == '>':
                        end = i + 2;
                        (void)st.pop();
                        last = '>';
                    case c == '>':
                        JFrame tag = st.pop()!!;
                        st.push({ 'c', tag.open, tag.open + 1 });
                        last = '>';
                }
            case 'c':
                switch {
                    case c == '{':
                        st.push({ '{', line, line + 1 });
                        last = '{';
                    case c == '<' && i + 1 < t.len && t[i + 1] == '/':
                        while (end < t.len && t[end - 1] != '>') end++;
                        (void)st.pop();
                        last = '>';
                    case c == '<':
                        end = jsx_open(&st, t, i, line);
                }
            default:
                // Code: the outermost element, or an expression in braces.
                switch {
                    case c == '"' || c == '\'':
                        end = skip_string(t, i);
                    case c == '`':
                        end = skip_template(t, i);
                    case c == '/' && i + 1 < t.len && t[i + 1] == '/':
                        end = skip_line(t, i);
                    case css_at_comment(t, i):
                        end = skip_block_comment(t, i);
                    case c == '/' && (last == 0 || "(,=?:&|{[!;}".contains_char(last)):
                        end = skip_regex(t, i);
                    case c == '<' && i + 1 < t.len && (is_letter(t[i + 1]) || t[i + 1] == '>') && (last == 0 || "(,=?:&|{[!>".contains_char(last)):
                        end = jsx_open(&st, t, i, line);
                    case c == '(' || c == '[' || c == '{':
                        st.push({ c, line, line + 1 });
                    case c == ')' || c == ']' || c == '}':
                        if (n) (void)st.pop();
                }
        }
        out.append(t[i:end - i]);
        if (!is_ws(t[end - 1])) last = t[end - 1];
        i = end;
    }
}

// An opening tag or fragment at `i`: push its frame and return where its name ends.
fn sz jsx_open(List{JFrame}* st, String t, sz i, int line) {
    if (t[i + 1] == '>') {
        st.push({ 'c', line, line + 1 });
        return i + 2;
    }
    sz end = i + 1;
    while (end < t.len && (is_word_char(t[end]) || t[end] == '.' || t[end] == ':' || t[end] == '-')) end++;
    st.push({ 'a', line, line + 1 });
    return end;
}

fn void trim_trailing_spaces(DString* out) {
    String s = out.str_view();
    sz n = s.len;
    while (n > 0 && (s[n - 1] == ' ' || s[n - 1] == '\t')) n--;
    out.chop(n);
}
