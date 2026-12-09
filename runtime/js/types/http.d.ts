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
