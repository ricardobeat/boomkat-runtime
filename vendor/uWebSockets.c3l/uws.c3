// C bindings for uSockets (us_*) and the uWebSockets C API in shim/uws_shim.cpp
// (uws_*). C3 names drop the C prefix: uws::app_new is uws_app_new.
module uws;

// ---- types

typedef UsTimer = void;
alias Callback = fn void(void* user);
alias UsTimerCb = fn void(UsTimer* t);
typedef UwsApp = void;
typedef UwsReq = void;
typedef UwsRes = void;
alias UwsReqCb = fn void(void* user, UwsReq* req, UwsRes* res);
alias UwsDataCb = fn void(void* user, char* chunk, sz len, CInt last);
alias UwsWritableCb = fn CInt(void* user, ulong offset);
struct UwsHeader {
    char* key;
    sz key_len;
    char* val;
    sz val_len;
}
alias ReadGate = fn CInt();
typedef UsSocket = void;
alias SockCb = fn UsSocket*(UsSocket*);
alias OpenCb = fn UsSocket*(UsSocket*, CInt, char*, CInt);
alias CloseCb = fn UsSocket*(UsSocket*, CInt, void*);
alias DataCb = fn UsSocket*(UsSocket*, char*, CInt);
alias ErrCb = fn UsSocket*(UsSocket*, CInt);
typedef UsListenSocket = void;
typedef UsContext = void;
struct UsContextOptions {
    ZString key_file_name;
    ZString cert_file_name;
    ZString passphrase;
    ZString dh_params_file_name;
    ZString ca_file_name;
    ZString ssl_ciphers;
    CInt ssl_prefer_low_memory_usage;
}
typedef UwsWs = void;
alias UwsWsOpenCb = fn void(ulong id, UwsWs* ws);
alias UwsWsMessageCb = fn void(ulong id, char* data, sz len, CInt binary);
alias UwsWsCloseCb = fn void(ulong id, CInt code, char* reason, sz len);
alias UwsWsDrainCb = fn void(ulong id);

// ---- HTTP apps, requests and responses

extern fn UwsApp* app_new(UwsReqCb cb, void* user) @cname("uws_app_new");
extern fn UwsApp* app_new_tls(UwsReqCb cb, void* user, ZString cert, ZString key) @cname("uws_app_new_tls");
extern fn void app_route(UwsApp* app, ZString method, ZString path, UwsReqCb cb, void* user) @cname("uws_app_route");
extern fn sz req_parameter(UwsReq* req, ushort index, char** out) @cname("uws_req_parameter");
extern fn CInt app_listen(UwsApp* app, ZString host, CInt port) @cname("uws_app_listen");
extern fn void app_stop(UwsApp* app, CInt force) @cname("uws_app_stop");
extern fn sz req_method(UwsReq* req, char** out) @cname("uws_req_method");
extern fn sz req_url(UwsReq* req, char** out) @cname("uws_req_url");
extern fn sz req_query(UwsReq* req, char** out) @cname("uws_req_query");
extern fn CInt req_headers(UwsReq* req, UwsHeader* out, CInt cap) @cname("uws_req_headers");
extern fn sz res_remote(UwsRes* res, char** out) @cname("uws_res_remote");
extern fn void res_on_data(UwsRes* res, UwsDataCb cb, void* user) @cname("uws_res_on_data");
extern fn void res_on_aborted(UwsRes* res, Callback cb, void* user) @cname("uws_res_on_aborted");
extern fn void res_on_writable(UwsRes* res, UwsWritableCb cb, void* user) @cname("uws_res_on_writable");
extern fn void res_write_status(UwsRes* res, char* status, sz len) @cname("uws_res_write_status");
extern fn void res_write_header(UwsRes* res, char* key, sz key_len, char* val, sz val_len) @cname("uws_res_write_header");
extern fn CInt res_write(UwsRes* res, char* data, sz len) @cname("uws_res_write");
extern fn void res_end(UwsRes* res, char* body, sz len) @cname("uws_res_end");
extern fn void res_close(UwsRes* res) @cname("uws_res_close");
extern fn void res_end_empty(UwsRes* res) @cname("uws_res_end_empty");
extern fn void res_end_static(UwsRes* res, char* status, sz status_len, char* headers, sz headers_len, char* body, sz body_len, bool empty) @cname("uws_res_end_static");
extern fn void res_cork(UwsRes* res, Callback cb, void* user) @cname("uws_res_cork");
extern fn void loop_on_pre(Callback cb, void* user) @cname("uws_loop_on_pre");
extern fn CInt poll_fd(void* poll) @cname("us_poll_fd");
extern fn void runtime_set_read_gate(ReadGate gate) @cname("us_runtime_set_read_gate");
extern fn void app_pool_init(UwsApp* app) @cname("uws_app_pool_init");
extern fn CInt app_pool_join(UwsApp* app, UwsApp* parent) @cname("uws_app_pool_join");
extern fn CInt app_pool_count(UwsApp* app) @cname("uws_app_pool_count");
extern fn CInt app_pool_idle(UwsApp* app) @cname("uws_app_pool_idle");

// ---- event loop and timers

extern fn void* loop() @cname("uws_loop");
extern fn void loop_run() @cname("uws_loop_run");
extern fn void loop_defer(void* loop, Callback cb, void* user) @cname("uws_loop_defer");
extern fn UsTimer* create_timer(void* loop, CInt fallthrough, CUInt ext_size) @cname("us_create_timer");
extern fn void* timer_ext(UsTimer* t) @cname("us_timer_ext");
extern fn void timer_set(UsTimer* t, UsTimerCb cb, CInt ms, CInt repeat_ms) @cname("us_timer_set");
extern fn void timer_set_ns(UsTimer* t, UsTimerCb cb, ulong ns) @cname("uws_timer_set_ns");
extern fn void loop_ref_delta(void* loop, CInt delta) @cname("uws_loop_ref_delta");
extern fn void timer_close(UsTimer* t) @cname("us_timer_close");

// ---- TCP sockets

extern fn UsContext* create_socket_context(CInt ssl, void* loop, CInt ext_size, UsContextOptions options) @cname("us_create_socket_context");
extern fn void* socket_context_ext(CInt ssl, UsContext* ctx) @cname("us_socket_context_ext");
extern fn void* socket_context_get_native_handle(CInt ssl, UsContext* ctx) @cname("us_socket_context_get_native_handle");
extern fn void socket_context_on_open(CInt ssl, UsContext* ctx, OpenCb cb) @cname("us_socket_context_on_open");
extern fn void socket_context_on_close(CInt ssl, UsContext* ctx, CloseCb cb) @cname("us_socket_context_on_close");
extern fn void socket_context_on_data(CInt ssl, UsContext* ctx, DataCb cb) @cname("us_socket_context_on_data");
extern fn void socket_context_on_writable(CInt ssl, UsContext* ctx, SockCb cb) @cname("us_socket_context_on_writable");
extern fn void socket_context_on_timeout(CInt ssl, UsContext* ctx, SockCb cb) @cname("us_socket_context_on_timeout");
extern fn void socket_context_on_end(CInt ssl, UsContext* ctx, SockCb cb) @cname("us_socket_context_on_end");
extern fn void socket_context_on_connect_error(CInt ssl, UsContext* ctx, ErrCb cb) @cname("us_socket_context_on_connect_error");
extern fn UsListenSocket* socket_context_listen(CInt ssl, UsContext* ctx, ZString host, CInt port, CInt options, CInt ext_size) @cname("us_socket_context_listen");
extern fn UsSocket* socket_context_connect(CInt ssl, UsContext* ctx, ZString host, CInt port, ZString source, CInt options, CInt ext_size) @cname("us_socket_context_connect");
extern fn void listen_socket_close(CInt ssl, UsListenSocket* ls) @cname("us_listen_socket_close");
extern fn CInt socket_write(CInt ssl, UsSocket* s, char* data, CInt len, CInt more) @cname("us_socket_write");
extern fn void* socket_ext(CInt ssl, UsSocket* s) @cname("us_socket_ext");
extern fn UsContext* socket_context(CInt ssl, UsSocket* s) @cname("us_socket_context");
extern fn void socket_shutdown(CInt ssl, UsSocket* s) @cname("us_socket_shutdown");
extern fn CInt socket_is_shut_down(CInt ssl, UsSocket* s) @cname("us_socket_is_shut_down");
extern fn UsSocket* socket_close(CInt ssl, UsSocket* s, CInt code, void* reason) @cname("us_socket_close");
extern fn CInt socket_local_port(CInt ssl, UsSocket* s) @cname("us_socket_local_port");
extern fn CInt socket_remote_port(CInt ssl, UsSocket* s) @cname("us_socket_remote_port");
extern fn void socket_remote_address(CInt ssl, UsSocket* s, char* buf, CInt* len) @cname("us_socket_remote_address");
extern fn void* socket_get_native_handle(CInt ssl, UsSocket* s) @cname("us_socket_get_native_handle");
extern fn void poll_change(void* p, void* loop, CInt events) @cname("us_poll_change");
extern fn CInt poll_events(void* p) @cname("us_poll_events");

// ---- teardown

extern fn void app_free(UwsApp* app) @cname("uws_app_free");
extern fn void socket_context_free(CInt ssl, UsContext* ctx) @cname("us_socket_context_free");

// ---- WebSockets

extern fn void ws_callbacks(UwsWsOpenCb open, UwsWsMessageCb message, UwsWsCloseCb close, UwsWsDrainCb drain) @cname("uws_ws_callbacks");
extern fn void* req_upgrade_context() @cname("uws_req_upgrade_context");
extern fn void res_upgrade(UwsRes* res, ulong id, char* key, sz key_len, char* protocol, sz protocol_len, char* extensions, sz extensions_len, void* context) @cname("uws_res_upgrade");
extern fn CInt ws_send(UwsWs* ws, char* data, sz len, CInt binary) @cname("uws_ws_send");
extern fn void ws_end(UwsWs* ws, CInt code, char* reason, sz len) @cname("uws_ws_end");
extern fn void ws_terminate(UwsWs* ws) @cname("uws_ws_terminate");
extern fn sz ws_buffered(UwsWs* ws) @cname("uws_ws_buffered");
