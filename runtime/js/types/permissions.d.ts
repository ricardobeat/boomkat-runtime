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
