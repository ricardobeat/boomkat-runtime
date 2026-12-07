import { Database, Statement, version } from "sqlite";
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const throws = (fn, message) => { let thrown = false; try { fn(); } catch (_) { thrown = true; } assert(thrown, message); };
assert(typeof version === "string", "SQLite version missing");
const db = new Database();
assert(db.inTransaction === false, "new database is in a transaction");
db.exec("BEGIN; SAVEPOINT nested");
assert(db.inTransaction === true, "explicit transaction not detected");
db.exec("ROLLBACK TO nested; RELEASE nested");
assert(db.inTransaction === true, "outer transaction lost after savepoint release");
db.exec("ROLLBACK");
assert(db.inTransaction === false, "rollback left transaction active");
db.transaction(() => {
    assert(db.inTransaction === true, "transaction callback not active");
    db.transaction(() => assert(db.inTransaction === true, "nested callback not active"))();
})();
assert(db.inTransaction === false, "transaction release left active state");
throws(() => Object.getOwnPropertyDescriptor(Database.prototype,"inTransaction").get.call({}), "invalid transaction receiver accepted");
// Transaction modes: BEGIN <mode> at the top level, savepoints when nested.
{
    const m = new Database();
    m.exec("CREATE TABLE t(v)");
    const add = m.transaction((v) => { m.query("INSERT INTO t VALUES (?)").run(v); return v; });
    assert(add.deferred === add && typeof add.immediate === "function" && typeof add.exclusive === "function", "transaction modes missing");
    assert(add.immediate("a") === "a" && add.exclusive("b") === "b", "transaction mode results lost");
    assert(m.inTransaction === false, "transaction mode left a transaction open");
    const failing = m.transaction(() => { add.immediate("nested"); throw new Error("stop"); });
    throws(() => failing.immediate(), "failing transaction did not throw");
    assert(m.inTransaction === false, "failed transaction left a transaction open");
    assert(m.query("SELECT group_concat(v) AS v FROM t").get().v === "a,b", "failed transaction was not rolled back");
    m.exec("BEGIN");
    add.immediate("inside"); // nests as a savepoint instead of a second BEGIN
    m.exec("ROLLBACK");
    assert(m.query("SELECT count(*) AS n FROM t").get().n === 2, "outer rollback missed a nested transaction");
    m.close();
}

{
    const b = new Database();
    for (const bad of [undefined, "", 42, "file:x.db"]) throws(() => b.backup(bad), "backup accepted " + String(bad));
    b.close();
}
// RETURNING reads back generated keys on ordinary tables.
{
    const r = new Database();
    r.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)");
    const row = r.query("INSERT INTO t(v) VALUES (?) RETURNING id, rowid AS r, v").get("x");
    assert(row.id === 1 && row.r === 1 && row.v === "x", "INSERT RETURNING lost generated keys");
    assert(r.query("INSERT INTO t(v) VALUES (?) RETURNING rowid").get("y").id === 2, "RETURNING rowid on an aliased key failed");
    r.close();
}


db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT UNIQUE, data BLOB, n INTEGER); CREATE INDEX names ON t(name);");
const insert = db.prepare("INSERT INTO t(name, data, n) VALUES (?, ?, ?)");
const result = insert.run("café😀", new Uint8Array([0, 1, 255]), 42);
assert(result.changes === 1 && result.lastInsertRowid === 1, "insert stats wrong");
insert.run(["second", new Uint8Array(0), -9223372036854775808n]);
insert.run("nul\0text", null, 9223372036854775807n);
const rows = db.query("SELECT * FROM t ORDER BY id");
const all = rows.all();
assert(all.length === 3 && all[0].name === "café😀", "rows or UTF-8 wrong");
assert(Object.getPrototypeOf(all[0]) === null, "rows must be safe dictionaries");
assert(all[0].data instanceof Uint8Array && all[0].data.join() === "0,1,255", "blob wrong");
assert(all[1].data.length === 0 && all[1].data !== null, "empty blob became null");
assert(all[2].name === "nul\0text" && all[2].data === null, "text NUL or null wrong");
assert(all[1].n === -9223372036854775808n && all[2].n === 9223372036854775807n, "int64 precision lost");
assert(rows.all()[0].data.join() === "0,1,255", "blob result did not survive statement reuse");
assert(db.query("SELECT 1 AS same, 2 AS same").get().same === 2, "duplicate column aliases");
const evolving=db.query("SELECT * FROM t");evolving.all();
db.exec("ALTER TABLE t ADD COLUMN added TEXT DEFAULT 'new'");
assert(evolving.all()[0].added === 'new', "metadata after automatic schema reprepare");
const longText='ASCII result data '.repeat(30);
assert(db.query('SELECT ? AS value').get(longText).value === longText, 'long text equality');
assert(db.query('SELECT ? AS value').get(longText+'\0').value === longText+'\0', 'long text NUL');
assert(db.query('SELECT ? AS value').get('é😀'.repeat(50)).value === 'é😀'.repeat(50), 'long Unicode text');
for (const n of [-140737488355329,-140737488355328,140737488355327,140737488355328,9007199254740991]) {
    const value=db.query('SELECT ? AS value').get(n).value;
    assert(value===n && JSON.stringify(value)===JSON.stringify(n), 'integer result boundary');
}
const alias='long column name '.repeat(30);
assert(db.query('SELECT 1 AS "'+alias+'"').get()[alias]===1,'long column alias');
const indexed=db.query('SELECT 2 AS "2", 1 AS "1", name FROM t').all();
assert(Object.keys(indexed[1]).join(',')==='1,2,name','shaped row numeric keys');
const retained=db.query('SELECT id,name FROM t ORDER BY id').all();delete retained[0].name;retained[0].extra=true;
Object.defineProperty(retained[1],'name',{get(){return 'changed'}});
assert(retained[2].name==='nul\0text'&&Object.keys(retained[2]).join(',')==='id,name','shaped row mutations isolated');
const named = db.query("SELECT id FROM t WHERE name = :name OR id = $id");
assert(named.get({ name: "second", id: 99 }).id === 2, "bare named binding wrong");
assert(named.get({ ":name": "missing", "$id": 1 }).id === 1, "prefixed named binding wrong");
assert(named.get({ name: "missing", id: 99 }) === undefined, "get should return undefined on no match");
throws(() => named.get({ name: "second" }), "missing binding accepted");
throws(() => named.get({ name: "second", id: 0, extra: 1 }), "extra binding accepted");
throws(() => insert.run(1), "wrong parameter count accepted");
throws(() => insert.run("bad", {}, 1), "object binding accepted");
throws(() => insert.run("bad", null, 9223372036854775808n), "overflow BigInt accepted");
throws(() => insert.run("bad", null, NaN), "NaN accepted");
throws(() => db.prepare("SELECT 1; SELECT 2"), "multiple prepared statements accepted");
throws(() => db.exec("SELECT 1\0; CREATE TABLE hidden(x)"), "NUL SQL accepted");
assert(db.query("SELECT 1; -- trailing comment").get()["1"] === 1, "trailing comment rejected");
throws(() => new Statement(), "statement constructor exposed native handles");
// Native positional calls must retain normal method receivers and fallback semantics.
const positional = db.prepare("SELECT ? AS value");
assert(positional instanceof Statement, "native receiver lost Statement prototype");
assert(positional.get.name === "get" && positional.get.length === 0, "native method metadata");
assert(Statement.prototype.get.call(positional, 17).value === 17, "borrowed statement method");
throws(() => Statement.prototype.get.call({}, 17), "forged statement receiver accepted");
throws(() => positional.get.call(new Proxy(positional, {}), 17), "proxy receiver bypassed statement identity");
assert(positional.get([23]).value === 23, "explicit positional array fallback");
const getterError = new Error("binding getter");
let caughtGetter;
let getterCalls = 0;
const getterArray = [];
Object.defineProperty(getterArray, 0, { get() { getterCalls++; return 29; } });
assert(positional.get(getterArray).value === 29 && getterCalls === 1, "binding array getter semantics");
const getterNamed = db.prepare("SELECT :value AS value");
try { getterNamed.get({ get value() { throw getterError; } }); }
catch (error) { caughtGetter = error; }
assert(caughtGetter === getterError, "binding getter exception identity");
positional.get = () => ({ value: 31 });
assert(positional.get().value === 31, "statement method override");
delete positional.get;
assert(positional.get(37).value === 37, "statement prototype method restoration");
positional.finalize();
throws(() => Statement.prototype.get.call(positional, 41), "native method ignored finalization");
const count = db.query("SELECT COUNT(*) AS n FROM t");
const transaction = db.transaction(name => insert.run(name, null, 1));
transaction("third");
assert(count.get().n === 4, "transaction did not commit");
throws(db.transaction(() => { insert.run("rollback", null, 1); throw new Error("rollback"); }), "transaction error swallowed");
assert(count.get().n === 4, "transaction did not roll back");
db.transaction(() => { transaction("nested"); })();
assert(count.get().n === 5, "nested savepoint failed");
throws(db.transaction(async () => { insert.run("async", null, 1); }), "async transaction accepted");
assert(count.get().n === 5, "async transaction did not roll back");
const originalError = __bk.error;
let errorEntries = 0;
__bk.error = () => { errorEntries++; db.close();
throws(() => db.inTransaction, "closed database transaction state accepted"); };
let constraint;
try { insert.run("second", null, 1); } catch (error) { constraint = error; }
__bk.error = originalError;
assert(errorEntries === 0, "error construction re-entered JS");
assert(constraint && constraint.code === "SQLITE_2067", "extended error code missing");
insert.run("after error", null, 1);
assert(count.get().n === 6, "statement not reusable after failure");
// In-memory attachments open no files; file targets need read and write grants.
db.exec("ATTACH ':memory:' AS scratch; DETACH scratch");
for (const sql of ["ATTACH '/tmp/sqlite-escape.db' AS other", "VACUUM INTO '/tmp/sqlite-escape.db'", "PRAGMA TEMP_STORE_DIRECTORY='/tmp'", "PRAGMA temp_store=FILE", "SELECT load_extension('/tmp/libbad')"])
    throws(() => db.exec(sql), "file bypass accepted: " + sql);
const unsafe = db.query('SELECT 1 AS "__proto__"').get();
assert(unsafe.__proto__ === 1 && Object.getPrototypeOf(unsafe) === null, "column polluted prototype");
rows.finalize(); rows.finalize();
throws(() => rows.all(), "finalized statement usable");
const invalidated = db.query("SELECT 1");
db.close(); db.close();
throws(() => invalidated.all(), "statement survived database close");
invalidated.finalize();
throws(() => db.exec("SELECT 1"), "closed database usable");
const reentrant = new Database();
const victim = reentrant.prepare("SELECT :x");
throws(() => victim.get({ get x() { reentrant.close(); return 1; } }), "binding getter closed a borrowed native handle");
// Cleanup must also finalize outstanding statements at normal process exit.
const remaining = new Database();
remaining.query("SELECT 1");
console.log("sqlite: passed (" + version + ")");
