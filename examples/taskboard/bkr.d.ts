// Type declarations for bkr's built-in modules, written by bkr types.
// Use with a tsconfig.json that includes this file and the web types:
//   { "compilerOptions": { "target": "ESNext", "module": "ESNext",
//       "lib": ["ESNext", "DOM", "DOM.Iterable"], "noEmit": true, "strict": true,
//       "allowImportingTsExtensions": true } }
// Request, Response, URL, WebSocket, streams and crypto.subtle are the web
// standard classes, so they come from lib "DOM". Re-run after upgrading bkr.

declare module "args" {
    export type Type = "string" | "number" | "boolean";
    export interface Option {
        type: Type;
        /** One letter or digit: -p. */
        short?: string;
        default?: unknown;
        required?: boolean;
        /** Collect repeated values in an array. */
        multiple?: boolean;
        choices?: readonly (string | number)[];
        description?: string;
    }
    export type Spec = Record<string, Type | Option>;
    type ValueOf<O> = O extends "string" ? string
        : O extends "number" ? number
        : O extends "boolean" ? boolean
        : O extends { type: infer T; multiple: true } ? ValueOf<T>[]
        : O extends { type: "boolean" } ? boolean
        : O extends { type: infer T; default: any } ? ValueOf<T>
        : O extends { type: infer T; required: true } ? ValueOf<T>
        : O extends { type: infer T } ? ValueOf<T> | undefined
        : never;
    export type Values<S extends Spec> = { [K in keyof S]: ValueOf<S[K]> };
    export class ArgsError extends Error {}
    /** With strict: false, unknown options are kept in positionals instead of throwing. */
    export function parse<const S extends Spec>(
        argv: readonly string[],
        spec: S,
        options?: { strict?: boolean },
    ): { values: Values<S>; positionals: string[] };
    /** A table of the options, for usage messages. */
    export function help(spec: Spec): string;
}

declare module "crypto" {
    type Bytes = ArrayBuffer | ArrayBufferView;
    export function randomBytes(size: number): Uint8Array<ArrayBuffer>;
    export function sha256(input: string | Bytes): Uint8Array<ArrayBuffer>;
    export function hex(bytes: Uint8Array): string;
    export function timingSafeEqual(a: Bytes, b: Bytes): boolean;
    /** Argon2id, encoded with its parameters and salt. */
    export function hashPassword(password: string): Promise<string>;
    export function verifyPassword(password: string, encoded: string): Promise<boolean>;
    export const subtle: SubtleCrypto;
}

declare module "file" {
    export type PathLike = string | URL;
    export interface FileInfo {
        kind: "file" | "dir" | "symlink" | "other";
        size: number;
        mtime: Date;
        mode: number;
    }
    export interface Handle {
        readonly rid: number;
        readonly readable: ReadableStream<Uint8Array>;
        readonly writable: WritableStream<Uint8Array>;
        /** The next chunk, or null at the end. */
        read(): Promise<Uint8Array<ArrayBuffer> | null>;
        write(data: string | Uint8Array): Promise<number>;
        closeWrite(): void;
        close(): void;
    }
    /** A Response body that streams the file from disk without reading it into memory. */
    export function body(path: PathLike): BodyInit;
    export function read(path: PathLike): Promise<Uint8Array<ArrayBuffer>>;
    export function readText(path: PathLike): Promise<string>;
    export function write(path: PathLike, data: string | Uint8Array, options?: { append?: boolean }): Promise<void>;
    export function writeText(path: PathLike, data: string | Uint8Array, options?: { append?: boolean }): Promise<void>;
    export function stat(path: PathLike): Promise<FileInfo>;
    export function exists(path: PathLike): Promise<boolean>;
    export function mkdir(path: PathLike, options?: { recursive?: boolean }): Promise<void>;
    export function remove(path: PathLike, options?: { recursive?: boolean }): Promise<void>;
    export function rename(from: PathLike, to: PathLike): Promise<void>;
    export function copy(from: PathLike, to: PathLike): Promise<void>;
    export function open(path: PathLike, mode?: "r" | "w" | "a" | "r+" | "w+" | "a+"): Promise<Handle>;
    export function list(path: PathLike): Promise<{ kind: FileInfo["kind"]; name: string }[]>;
}

declare module "http" {
    export interface RouteRequest extends Request {
        /** Values of the route's :name and * segments. */
        params: Record<string, string>;
    }
    export interface Server {
        hostname: string;
        port: number;
        url: URL;
        /** Resolves once the server has stopped. */
        finished: Promise<void>;
        /** Resolves when every HTTP worker is listening. */
        ready: Promise<Server>;
        readonly workers: number;
        /** The client address of a request this server received, or null. */
        requestIP(request: Request): { address: string; family: "IPv4" | "IPv6" } | null;
        stop(force?: boolean): Promise<void>;
        [Symbol.asyncDispose](): Promise<void>;
    }
    export type RouteHandler = (request: RouteRequest, server: Server) => Response | Promise<Response>;
    export type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "TRACE" | "CONNECT";
    export type MethodHandlers = Partial<Record<Method, RouteHandler | Response>>;
    /** Serves files from `dir` under a route ending in /*. */
    export interface DirectoryRoute {
        dir: string;
        /** Serve .ts/.tsx/.jsx (and .js requests for them) as JavaScript. */
        transpile?: boolean;
        sourceMaps?: "linked" | "inline" | false;
        /** Added to every response; the route's content-type and etag win. */
        headers?: HeadersInit;
    }
    export type Routes = Record<string, RouteHandler | Response | MethodHandlers | DirectoryRoute | false>;
    /** Runs around every function route, directory route and fetch. */
    export type Middleware = (
        request: RouteRequest,
        next: () => Promise<Response>,
        server: Server,
    ) => Response | Promise<Response>;
    export interface ServeOptions {
        hostname?: string;
        port?: number;
        tls?: { cert: string; key: string };
        static?: Record<string, Response>;
        routes?: Routes;
        middleware?: Middleware[];
        fetch?: (request: Request, server: Server) => Response | Promise<Response>;
        error?: (error: unknown) => Response | Promise<Response>;
        onListen?: (server: Server) => void;
        /** Bytes one request body may hold; a larger body gets 413. Defaults to 16 MiB. */
        maxRequestBodySize?: number;
    }
    export function serve(options: ServeOptions): Server;
    export function serve(fetch: (request: Request, server: Server) => Response | Promise<Response>): Server;
    export function upgradeWebSocket(
        request: Request,
        options?: { protocol?: string },
    ): { socket: WebSocket; response: Response };

    export interface CookieOptions {
        /** Defaults to "/". */
        path?: string;
        domain?: string;
        /** Seconds. */
        maxAge?: number;
        expires?: Date;
        httpOnly?: boolean;
        secure?: boolean;
        sameSite?: "Strict" | "Lax" | "None";
        partitioned?: boolean;
        /** "secure" adds __Secure-, "host" adds __Host- (and enforces its rules). */
        prefix?: "secure" | "host";
    }
    export function getCookie(request: Request): Record<string, string>;
    export function getCookie(request: Request, name: string): string | undefined;
    export function serializeCookie(name: string, value: string, options?: CookieOptions): string;
    export function setCookie<T extends Response | Headers>(target: T, name: string, value: string, options?: CookieOptions): T;
    export function deleteCookie<T extends Response | Headers>(target: T, name: string, options?: CookieOptions): T;
}

declare module "net" {
    import type { Handle } from "file";
    export interface Conn extends Handle {
        readonly localPort: number;
        readonly remoteAddress: string;
        readonly remotePort: number;
    }
    export interface Listener extends AsyncIterable<Conn> {
        readonly hostname: string;
        readonly port: number;
        /** The next connection, or null once closed. */
        accept(): Promise<Conn | null>;
        close(): void;
    }
    export function connect(options: { hostname: string; port: number; tls?: boolean }): Promise<Conn>;
    export function listen(options: { hostname?: string; port?: number }): Listener;
    export function resolve(hostname: string): Promise<string[]>;
}

declare module "path" {
    export const sep: "/";
    export const delimiter: ":";
    export interface ParsedPath { root: string; dir: string; base: string; ext: string; name: string }
    export function normalize(path: string): string;
    export function join(...parts: string[]): string;
    export function isAbsolute(path: string): boolean;
    export function resolve(...parts: string[]): string;
    export function relative(from: string, to: string): string;
    export function dirname(path: string): string;
    export function basename(path: string, ext?: string): string;
    export function extname(path: string): string;
    export function parse(path: string): ParsedPath;
    export function format(parts: Partial<ParsedPath>): string;
    export function toFileUrl(path: string): URL;
    export function fromFileUrl(url: string | URL): string;
}

declare module "permissions" {
    export type Name = "net" | "read" | "write" | "env" | "run" | "ffi" | "sys" | "import";
    export type Descriptor =
        | Name
        | { name: Name; host?: string; path?: string; variable?: string; command?: string; kind?: string };
    export type State = { state: "granted" | "prompt" | "denied" };
    export function query(descriptor: Descriptor): Promise<State>;
    export function request(descriptor: Descriptor): Promise<State>;
    export function revoke(descriptor: Descriptor): Promise<State>;
}

declare module "process" {
    import type { Handle } from "file";
    /** Arguments after the script path. */
    export const args: string[];
    /** Absolute path of the main module. */
    export const main: string;
    export const execPath: string;
    export const pid: number;
    export function exit(code?: number): never;
    export const env: {
        get(name: string): string | undefined;
        set(name: string, value: string | number | boolean): void;
        delete(name: string): void;
        toObject(): Record<string, string>;
    };
    export const stdin: Handle;
    export const stdout: Handle;
    export const stderr: Handle;
    export type Stdio = "piped" | "inherit" | "null";
    export interface SpawnOptions {
        args?: string[];
        /** Replaces the environment when given. */
        env?: Record<string, string>;
        cwd?: string;
        stdin?: Stdio;
        stdout?: Stdio;
        stderr?: Stdio;
    }
    export interface Child {
        readonly pid: number;
        readonly stdin: Handle | null;
        readonly stdout: Handle | null;
        readonly stderr: Handle | null;
        /** The exit code. */
        readonly status: Promise<number>;
        kill(signal?: number): void;
    }
    export function spawn(command: string, options?: SpawnOptions): Child;
    export function run(
        command: string,
        options?: Omit<SpawnOptions, "stdout" | "stderr">,
    ): Promise<{ code: number; stdout: Uint8Array<ArrayBuffer>; stderr: Uint8Array<ArrayBuffer> }>;
}

declare module "repl" {}

declare module "sqlite" {
    /** What a parameter can bind; booleans bind as 1 or 0. */
    export type Value = string | number | bigint | boolean | Uint8Array | null;
    export type Bindings = Value[] | Record<string, Value>;
    /** A result row by column name. Pass your own row type to get and all. */
    export type Row = Record<string, string | number | bigint | Uint8Array | null>;
    export class Statement {
        private constructor();
        /** The first row, or undefined when there is none. */
        get<T = Row>(...values: Value[] | [Bindings]): T | undefined;
        all<T = Row>(...values: Value[] | [Bindings]): T[];
        run(...values: Value[] | [Bindings]): { changes: number; lastInsertRowid: number | bigint };
        finalize(): void;
        [Symbol.dispose](): void;
    }
    export interface Transaction<F extends (...args: any[]) => any> {
        (...args: Parameters<F>): ReturnType<F>;
        deferred: Transaction<F>;
        immediate: Transaction<F>;
        exclusive: Transaction<F>;
    }
    export class Database {
        constructor(path?: string, options?: { readonly?: boolean });
        readonly inTransaction: boolean;
        exec(sql: string): void;
        prepare(sql: string): Statement;
        query(sql: string): Statement;
        /** Runs `fn` in a transaction, or a savepoint when nested. `fn` must be synchronous. */
        transaction<F extends (...args: any[]) => any>(fn: F): Transaction<F>;
        /** A consistent, compacted copy (VACUUM INTO); the target must not exist. */
        backup(path: string): void;
        close(): void;
        [Symbol.dispose](): void;
    }
    export const version: string;
}

declare module "test" {
    type Fn = () => void | Promise<void>;
    interface TestFn {
        (name: string, fn: Fn): void;
        skip(name: string, fn?: Fn): void;
        only(name: string, fn: Fn): void;
        todo(name: string): void;
    }
    interface DescribeFn {
        /** `fn` must be synchronous. */
        (name: string, fn: () => void): void;
        skip(name: string, fn: () => void): void;
        only(name: string, fn: () => void): void;
    }
    export const test: TestFn;
    export const it: TestFn;
    export const describe: DescribeFn;
    export function beforeAll(fn: Fn): void;
    export function afterAll(fn: Fn): void;
    export function beforeEach(fn: Fn): void;
    export function afterEach(fn: Fn): void;
    export class AssertionError extends Error {}
    export function assert(condition: unknown, message?: string): asserts condition;
    export function assertEquals<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    export function assertNotEquals(actual: unknown, expected: unknown, message?: string): void;
    export function assertStrictEquals<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    export function assertMatch(text: string, pattern: RegExp, message?: string): void;
    type ErrorClass<E extends Error> = new (...args: any[]) => E;
    export function assertThrows<E extends Error = Error>(fn: () => unknown, ErrorClass?: ErrorClass<E>, includes?: string): E;
    export function assertRejects<E extends Error = Error>(
        fn: (() => PromiseLike<unknown>) | PromiseLike<unknown>,
        ErrorClass?: ErrorClass<E>,
        includes?: string,
    ): Promise<E>;
    export function fail(message?: string): never;
    /** Internal: the `bkr test` runner's entry point. */
    export function __run(args: string[]): Promise<void>;
}

declare module "typescript" {
    export interface TranspileOptions {
        /** Decides TS vs TSX parsing by extension; defaults to module.ts. */
        filename?: string;
        /** Parse as a module (default) or a script. */
        module?: boolean;
        jsx?: "automatic" | "classic";
        jsxImportSource?: string;
        jsxFactory?: string;
        jsxFragmentFactory?: string;
    }
    /** Erases types and lowers JSX. Throws SyntaxError "message (line:column)". */
    export function transpile(source: string, options?: TranspileOptions & { sourceMap?: "inline" | false }): string;
    /** `map` is a version 3 source map as JSON text. */
    export function transpileWithMap(source: string, options?: TranspileOptions): { code: string; map: string };
}
