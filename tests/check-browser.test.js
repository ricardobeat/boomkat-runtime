// `bkr check --browser`: parses browser modules and follows their imports.
// Run with: bkr test --no-sandbox -A tests/check-browser.test.js
import { test, assertEquals, assert } from "test";
import { execPath, run } from "process";
import { mkdir, remove, writeText } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);
const dec = new TextDecoder();

async function check(dir, ...flags) {
    const { code, stdout, stderr } = await run(execPath, { args: ["check", "--browser", ...flags], cwd: dir });
    return { code, out: (dec.decode(stdout) + dec.decode(stderr)).trim().split("\n") };
}

async function fixture(files, fn) {
    const dir = `${here}/.check-browser-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await mkdir(dir, { recursive: true });
    try {
        for (const [name, text] of Object.entries(files)) {
            await mkdir(dirname(`${dir}/${name}`), { recursive: true });
            await writeText(`${dir}/${name}`, text);
        }
        await fn(dir);
    } finally {
        await remove(dir, { recursive: true });
    }
}

const page = `<!doctype html><script type="importmap">{"imports":{"preact":"/v/preact.mjs","preact/jsx-runtime":"/v/jsx.mjs","lib/":"/v/lib/"}}</script>`;

test("a clean module graph passes", async () => {
    await fixture({
        "index.html": page,
        "app/main.tsx": [
            `import { render } from "preact";`,
            `import { helper } from "lib/helper.js";`,
            `import { util } from "./util.ts";`,
            `import { legacy } from "./legacy.js";`, // served from legacy.ts by directory routes
            `import "./style.css";`,
            `import { vendor } from "/vendor/x.mjs";`, // server path: depends on routes, skipped
            `// import "./commented-out.ts";`,
            `const text = "import './in-a-string.ts'";`,
            "const tpl = `\nimport x from \"./in-a-template.ts\";`;",
            "const dyn = `await import(\"./in-a-template.js\")`;",
            `const quoted = 'import("./in-single-quotes.js")';`,
            `const later = () => import("./lazy.tsx");`,
            `render(<p>{util + legacy}</p>, document.body);`,
        ].join("\n"),
        "app/util.ts": `export const util: number = 1;`,
        "app/legacy.ts": `export const legacy = 2;`,
        "app/lazy.tsx": `export default () => <b />;`,
        "app/style.css": `p { color: red }`,
    }, async (dir) => {
        const { code, out } = await check(dir, "--import-map=index.html", "app/main.tsx");
        assertEquals(out, ["5 modules checked"]);
        assertEquals(code, 0);
    });
});

test("problems are reported with their module and position", async () => {
    await fixture({
        "map.json": `{"imports":{"preact":"/v/preact.mjs"}}`,
        "main.ts": [
            `import "./broken.ts";`,
            `import "./missing.ts";`,
            `import "./extensionless";`,
            `import "react";`,
            `import "preact";`,
        ].join("\n"),
        "broken.ts": `export const a = 1;\nconst b = ;`,
        "extensionless.ts": `export {};`,
    }, async (dir) => {
        const { code, out } = await check(dir, "--import-map=map.json", "main.ts");
        assertEquals(code, 1);
        assertEquals(out[0], "2 modules checked");
        assertEquals(out.slice(1).sort(), [
            `error: broken.ts: unexpected token (2:11)`,
            `error: main.ts: "react" is not in the import map`,
            `error: main.ts: cannot resolve "./extensionless"`,
            `error: main.ts: cannot resolve "./missing.ts"`,
        ]);
    });
});

test("without an import map, bare imports are listed", async () => {
    await fixture({ "main.js": `import "preact";\nimport "preact/hooks";` }, async (dir) => {
        const { code, out } = await check(dir, "main.js");
        assertEquals(code, 0);
        assertEquals(out, ["1 module checked", "bare imports (pass --import-map to check them): preact, preact/hooks"]);
    });
});

test("usage errors", async () => {
    await fixture({ "page.html": "<p>no map</p>" }, async (dir) => {
        let r = await check(dir, "missing.ts");
        assertEquals([r.code, r.out.at(-1)], [1, "error: missing.ts: not found"]);
        r = await check(dir, "--import-map=page.html", "x.ts");
        assertEquals(r.code, 2);
        assert(r.out[0].includes("no <script type=\"importmap\">"), r.out.join("\n"));
        r = await check(dir, "--bogus", "x.ts");
        assertEquals([r.code, r.out[0]], [2, "error: unknown option --bogus"]);
        r = await check(dir);
        assertEquals(r.code, 2);
    });
});
