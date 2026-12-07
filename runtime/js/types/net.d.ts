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
