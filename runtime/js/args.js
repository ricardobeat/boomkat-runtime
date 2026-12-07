// Command-line option parsing.
//
//   import { parse, help } from "args";
//   import { args } from "process";
//   const { values, positionals } = parse(args, {
//       port: { type: "number", short: "p", default: 8080, description: "port to listen on" },
//       host: "string",
//       verbose: "boolean",
//       tag: { type: "string", multiple: true },
//   });
//
// Accepted forms: --name=value, --name value, -p value, -p=value, grouped
// boolean shorts (-vq), --flag / --no-flag for booleans, and -- to end
// options. Option names may be written kebab-case on the command line
// (--dry-run) for a camelCase spec key (dryRun).

const TYPES = new Set(["string", "number", "boolean"]);

export class ArgsError extends Error {
    constructor(message) {
        super(message);
        this.name = "ArgsError";
    }
}

const kebab = (name) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

function normalize(spec) {
    if (!spec || typeof spec !== "object") throw new TypeError("args spec must be an object");
    const options = new Map();
    const longs = new Map();
    const shorts = new Map();
    for (const [key, raw] of Object.entries(spec)) {
        const o = typeof raw === "string" ? { type: raw } : { ...raw };
        if (!TYPES.has(o.type)) throw new TypeError(`option ${key}: type must be string, number or boolean`);
        if (o.short !== undefined && !/^[A-Za-z0-9]$/.test(o.short))
            throw new TypeError(`option ${key}: short must be one letter or digit`);
        if (o.choices !== undefined && (!Array.isArray(o.choices) || o.type === "boolean"))
            throw new TypeError(`option ${key}: choices must be an array of values`);
        o.key = key;
        o.flag = kebab(key);
        options.set(key, o);
        longs.set(o.flag, o);
        longs.set(key, o);
        if (o.short !== undefined) {
            if (shorts.has(o.short)) throw new TypeError(`short option -${o.short} is used twice`);
            shorts.set(o.short, o);
        }
    }
    return { options, longs, shorts };
}

function convert(o, text) {
    if (o.type === "number") {
        const n = Number(text);
        if (text.trim() === "" || !Number.isFinite(n)) throw new ArgsError(`--${o.flag} expects a number, got "${text}"`);
        text = n;
    }
    if (o.choices && !o.choices.includes(text))
        throw new ArgsError(`--${o.flag} must be one of ${o.choices.join(", ")}`);
    return text;
}

// parse(argv, spec, { strict = true }) -> { values, positionals }
// With strict: false, unknown options are kept in positionals instead of throwing.
export function parse(argv, spec, { strict = true } = {}) {
    const { options, longs, shorts } = normalize(spec);
    const values = {};
    const positionals = [];
    const set = (o, value) => {
        if (o.multiple) (values[o.key] ||= []).push(value);
        else values[o.key] = value;
    };
    // The next argument as a value, unless it is another option: --name=-x
    // passes a value that starts with a dash. Negative numbers are values.
    const next = (i, o, label) => {
        const value = i + 1 < argv.length ? String(argv[i + 1]) : undefined;
        if (value === undefined || (value.startsWith("-") && value !== "-" && !(o.type === "number" && /^-\d/.test(value))))
            throw new ArgsError(`${label} needs a value`);
        return value;
    };
    const digitShorts = [...shorts.keys()].some((k) => /\d/.test(k));
    const unknown = (arg) => {
        if (strict) throw new ArgsError(`unknown option ${arg}`);
        positionals.push(arg);
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = String(argv[i]);
        if (arg === "--") {
            positionals.push(...argv.slice(i + 1).map(String));
            break;
        }
        if (arg.startsWith("--")) {
            const eq = arg.indexOf("=");
            const name = arg.slice(2, eq < 0 ? undefined : eq);
            let o = longs.get(name);
            if (!o && name.startsWith("no-") && longs.get(name.slice(3))?.type === "boolean") {
                if (eq >= 0) throw new ArgsError(`${arg.slice(0, eq)} does not take a value`);
                set(longs.get(name.slice(3)), false);
                continue;
            }
            if (!o) { unknown(arg); continue; }
            if (o.type === "boolean") {
                if (eq < 0) set(o, true);
                else if (arg.slice(eq + 1) === "true" || arg.slice(eq + 1) === "false") set(o, arg.slice(eq + 1) === "true");
                else throw new ArgsError(`--${o.flag} is a flag; use --${o.flag} or --no-${o.flag}`);
                continue;
            }
            if (eq >= 0) set(o, convert(o, arg.slice(eq + 1)));
            else set(o, convert(o, next(i++, o, `--${o.flag}`)));
            continue;
        }
        // "-5" is a positional number unless the spec declares digit shorts.
        if (arg.startsWith("-") && arg.length > 1 && (digitShorts || !/^-\d/.test(arg))) {
            // -abc: booleans may be grouped; a value-taking short ends the group.
            const body = arg.slice(1);
            for (let j = 0; j < body.length; j++) {
                const o = shorts.get(body[j]);
                if (!o) { unknown(strict ? "-" + body[j] : "-" + body.slice(j)); break; }
                if (o.type === "boolean") { set(o, true); continue; }
                let rest = body.slice(j + 1);
                if (rest.startsWith("=")) rest = rest.slice(1);
                if (rest) set(o, convert(o, rest));
                else set(o, convert(o, next(i++, o, `-${o.short}`)));
                break;
            }
            continue;
        }
        positionals.push(arg);
    }

    for (const o of options.values()) {
        if (values[o.key] !== undefined) continue;
        if (o.default !== undefined) values[o.key] = o.multiple && !Array.isArray(o.default) ? [o.default] : o.default;
        else if (o.required) throw new ArgsError(`--${o.flag} is required`);
        else if (o.type === "boolean" && !o.multiple) values[o.key] = false;
    }
    return { values, positionals };
}

// A table of the options in `spec`, for usage messages.
export function help(spec) {
    const { options } = normalize(spec);
    const rows = [...options.values()].map((o) => {
        const value = o.type === "boolean" ? "" : o.choices ? ` <${o.choices.join("|")}>` : ` <${o.type}>`;
        const left = `${o.short ? `-${o.short}, ` : "    "}--${o.flag}${value}`;
        const notes = [o.description, o.required && "required", o.multiple && "repeatable",
            o.default !== undefined && `default: ${JSON.stringify(o.default)}`].filter(Boolean);
        return [left, notes.join("; ")];
    });
    const width = Math.max(0, ...rows.map(([left]) => left.length));
    return rows.map(([left, notes]) => ("  " + left.padEnd(width + 2) + notes).trimEnd()).join("\n");
}
