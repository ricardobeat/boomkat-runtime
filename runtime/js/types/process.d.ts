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
