// `bkr check --browser [--import-map=FILE] entry...`: check browser modules
// the way a browser will load them. Each module is parsed (TS, TSX, JSX and JS
// alike) and its imports followed:
//   - relative imports must name a file that exists; a .js import of a TS
//     source is accepted, since directory routes serve it that way. Absolute
//     paths depend on the server's routes and are skipped;
//   - bare imports must be keys (or "prefix/" keys) of the import map, when
//     one is given as an HTML page or a JSON file.
// Prints one line per problem and exits 1 if there were any.
import { args, exit } from "process";
import { readText, exists, stat } from "file";
import { dirname, resolve, relative, extname } from "path";
import { transpile } from "typescript";

const MODULE_EXT = new Set([".js", ".mjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"]);
const TS_SOURCES = [".tsx", ".ts", ".jsx", ".mts", ".cts"]; // same order as directory routes

// Imports in transpiled output, where statements start their own line,
// strings use double quotes and comments are gone. String and template
// literal bodies are masked first, so import-like text inside them is ignored.
// (Strings end at a line break, so a quote inside a regex literal can at worst
// hide imports on its own line.)
const STATIC = /^(?:import|export)\b[^\n]*?\bfrom "\0(\d+)";$/gm;
const SIDE_EFFECT = /^import "\0(\d+)";$/gm;
const DYNAMIC = /\bimport\("\0(\d+)"\)/g;

// Replace each string body with \0<index> and each template literal with an
// empty one; returns the masked code and the decoded strings.
function mask(code) {
    const strings = [];
    let out = "";
    for (let i = 0; i < code.length; i++) {
        const c = code[i];
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < code.length && code[j] !== c && code[j] !== "\n") j += code[j] === "\\" ? 2 : 1;
            const body = code.slice(i + 1, j);
            let value = body;
            try { value = c === '"' ? JSON.parse(code.slice(i, j + 1)) : body; } catch {}
            out += c + "\0" + (strings.push(value) - 1) + c;
            i = j;
        } else if (c === "`") {
            let j = i + 1;
            while (j < code.length && code[j] !== "`") j += code[j] === "\\" ? 2 : 1;
            out += "``";
            i = j;
        } else {
            out += c;
        }
    }
    return { masked: out, strings };
}

const problems = [];
const cwd = resolve(".");
const show = (path) => relative(cwd, path) || path;

async function isFile(path) {
    return (await exists(path)) && (await stat(path)).kind === "file";
}

async function loadImportMap(path) {
    const text = await readText(path);
    let json = text;
    if (/\.html?$/i.test(path)) {
        const match = /<script\b[^>]*\btype\s*=\s*["']?importmap["']?[^>]*>([\s\S]*?)<\/script>/i.exec(text);
        if (!match) throw new Error(`${show(path)}: no <script type="importmap"> found`);
        json = match[1];
    }
    const map = JSON.parse(json);
    return Object.keys(map.imports || {});
}

function mapped(keys, spec) {
    return keys.some((key) => key === spec || (key.endsWith("/") && spec.startsWith(key)));
}

async function resolveFile(spec, from) {
    const target = resolve(dirname(from), spec);
    if (await isFile(target)) return target;
    const js = /^(.*)\.m?js$/.exec(target);
    if (js) for (const ext of TS_SOURCES) if (await isFile(js[1] + ext)) return js[1] + ext;
    return null;
}

function importsOf(code) {
    const { masked, strings } = mask(code);
    const specs = new Set();
    for (const re of [STATIC, SIDE_EFFECT, DYNAMIC]) for (const m of masked.matchAll(re)) specs.add(strings[Number(m[1])]);
    return specs;
}

async function main() {
    let mapKeys = null;
    const entries = [];
    for (const arg of args) {
        if (arg === "--browser") continue;
        if (arg.startsWith("--import-map=")) mapKeys = await loadImportMap(resolve(arg.slice(13)));
        else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
        else entries.push(resolve(arg));
    }
    if (!entries.length) throw new Error("usage: bkr check --browser [--import-map=FILE] entry...");

    const seen = new Set();
    const queue = [];
    for (const entry of entries) {
        if (!(await isFile(entry))) problems.push(`${show(entry)}: not found`);
        else queue.push(entry);
    }
    const bare = new Set();
    while (queue.length) {
        const file = queue.shift();
        if (seen.has(file)) continue;
        seen.add(file);
        if (!MODULE_EXT.has(extname(file))) continue; // stylesheets, JSON and other assets
        let code;
        try {
            code = transpile(await readText(file), { filename: file });
        } catch (error) {
            problems.push(`${show(file)}: ${error.message}`);
            continue;
        }
        for (const spec of importsOf(code)) {
            if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) continue; // URLs load as they are
            if (spec.startsWith("/")) continue; // a server path: which file serves it depends on the routes
            if (spec.startsWith("./") || spec.startsWith("../")) {
                const target = await resolveFile(spec, file);
                if (target) queue.push(target);
                else problems.push(`${show(file)}: cannot resolve "${spec}"`);
            } else if (spec === "." || spec === "..") {
                problems.push(`${show(file)}: "${spec}" is not a module path`);
            } else if (mapKeys) {
                if (!mapped(mapKeys, spec)) problems.push(`${show(file)}: "${spec}" is not in the import map`);
            } else {
                bare.add(spec);
            }
        }
    }

    console.log(`${seen.size} module${seen.size === 1 ? "" : "s"} checked`);
    if (bare.size) console.log(`bare imports (pass --import-map to check them): ${[...bare].sort().join(", ")}`);
    for (const problem of problems) console.log("error: " + problem);
    exit(problems.length ? 1 : 0);
}

try {
    await main();
} catch (error) {
    console.log("error: " + (error && error.message || error));
    exit(2);
}
