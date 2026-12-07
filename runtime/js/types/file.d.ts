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
