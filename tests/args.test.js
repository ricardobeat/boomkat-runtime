// Command-line option parsing. Run with: bkr test tests/args.test.js
import { test, assertEquals, assertThrows } from "test";
import { parse, help, ArgsError } from "args";

const spec = {
    port: { type: "number", short: "p", default: 8080, description: "port to listen on" },
    host: "string",
    verbose: { type: "boolean", short: "v" },
    quiet: { type: "boolean", short: "q" },
    tag: { type: "string", short: "t", multiple: true },
    dryRun: "boolean",
    mode: { type: "string", choices: ["dev", "prod"] },
};

test("long, short and grouped options", () => {
    assertEquals(parse(["--port=3000", "--host", "0.0.0.0", "-vq", "-t", "a", "-tb", "--tag=c", "file.txt"], spec), {
        values: { port: 3000, host: "0.0.0.0", verbose: true, quiet: true, tag: ["a", "b", "c"], dryRun: false },
        positionals: ["file.txt"],
    });
    assertEquals(parse(["-p3000"], spec).values.port, 3000);
    assertEquals(parse(["-p=3000"], spec).values.port, 3000);
    assertEquals(parse(["-qp", "1"], spec).values, { port: 1, quiet: true, verbose: false, dryRun: false });
});

test("defaults, booleans and kebab-case names", () => {
    assertEquals(parse([], spec).values, { port: 8080, verbose: false, quiet: false, dryRun: false });
    assertEquals(parse(["--dry-run"], spec).values.dryRun, true);
    assertEquals(parse(["--dryRun"], spec).values.dryRun, true);
    assertEquals(parse(["--verbose", "--no-verbose"], spec).values.verbose, false);
    assertEquals(parse(["--verbose=false"], spec).values.verbose, false);
    assertEquals(parse([], { tag: { type: "string", multiple: true, default: "x" } }).values.tag, ["x"]);
});

test("positionals, -- and negative numbers", () => {
    assertEquals(parse(["a", "--", "--port", "-v"], spec).positionals, ["a", "--port", "-v"]);
    assertEquals(parse(["-5", "-"], spec).positionals, ["-5", "-"]);
    assertEquals(parse(["--port", "-1"], spec).values.port, -1);
});

test("errors explain what went wrong", () => {
    const error = (argv, message, s = spec) => assertThrows(() => parse(argv, s), ArgsError, message);
    error(["--nope"], "unknown option --nope");
    error(["-x"], "unknown option -x");
    error(["--port"], "--port needs a value");
    error(["--port=abc"], "--port expects a number");
    error(["--mode=test"], "--mode must be one of dev, prod");
    error(["--verbose=yes"], "--verbose is a flag");
    error(["--no-host"], "unknown option --no-host");
    error([], "--name is required", { name: { type: "string", required: true } });
    assertEquals(parse(["--nope", "x"], spec, { strict: false }).positionals, ["--nope", "x"]);
});

test("values, digit shorts and lenient groups", () => {
    assertThrows(() => parse(["--host", "--verbose"], spec), ArgsError, "--host needs a value");
    assertThrows(() => parse(["-t", "-v"], spec), ArgsError, "-t needs a value");
    assertEquals(parse(["--host=-x", "--host", "-"], spec).values.host, "-");
    assertEquals(parse(["--port", "-8"], spec).values.port, -8);
    assertEquals(parse(["-1"], { one: { type: "boolean", short: "1" } }).values.one, true);
    assertEquals(parse(["-xv"], spec, { strict: false }).positionals, ["-xv"]);
    assertEquals(parse(["-vx"], spec, { strict: false }), {
        values: { port: 8080, verbose: true, quiet: false, dryRun: false }, positionals: ["-x"],
    });
});

test("invalid specs are rejected", () => {
    assertThrows(() => parse([], { a: "date" }), TypeError);
    assertThrows(() => parse([], { a: { type: "string", short: "ab" } }), TypeError);
    assertThrows(() => parse([], { a: { type: "boolean", short: "x" }, b: { type: "boolean", short: "x" } }), TypeError);
    assertThrows(() => parse([], { a: { type: "boolean", choices: [true] } }), TypeError);
});

test("help lists every option", () => {
    assertEquals(help({ port: spec.port, verbose: spec.verbose, dryRun: "boolean", mode: spec.mode }), [
        "  -p, --port <number>    port to listen on; default: 8080",
        "  -v, --verbose",
        "      --dry-run",
        "      --mode <dev|prod>",
    ].join("\n"));
});
