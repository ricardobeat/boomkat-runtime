import { Database } from "sqlite";
import { args } from "process";
import { revoke } from "permissions";
const [path, mode] = args;
const assert = (ok, message) => { if (!ok) throw new Error(message); };
if (mode === "deny") {
    let error;
    try { new Database(path); } catch (e) { error = e; }
    assert(error && error.code === "PERMISSION_DENIED", "database permission bypassed");
} else if (mode === "readonly") {
    const db = new Database(path, { readonly: true });
    assert(db.query("SELECT v FROM t").get().v === "persisted", "readonly read failed");
    let error;
    try { db.exec("INSERT INTO t VALUES ('wrong')"); } catch (e) { error = e; }
    assert(error && error.code.startsWith("SQLITE_"), "readonly database allowed writes");
    db.close();
} else {
    const db = new Database(path);
    db.exec("CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('persisted')");
    assert(db.query("SELECT v FROM t").get().v === "persisted", "persistent query failed");
    if (mode === "create") {
        // ATTACH and VACUUM INTO follow the same grants as opening a database.
        db.backup(path + ".backup");
        const copy = new Database(path + ".backup", { readonly: true });
        assert(copy.query("SELECT v FROM t").get().v === "persisted", "backup is incomplete");
        copy.close();
        db.exec(`ATTACH '${path}.attached' AS extra; CREATE TABLE extra.x(v); DETACH extra`);
        const refused = (sql, ...params) => {
            try { db.prepare(sql).run(...params); } catch (e) { return String(e.code).startsWith("SQLITE_"); }
            return false;
        };
        assert(refused("VACUUM INTO '/bkr-outside-grant.sqlite'"), "VACUUM INTO escaped the grant");
        assert(refused("ATTACH '/bkr-outside-grant.sqlite' AS o"), "ATTACH escaped the grant");
        assert(refused("ATTACH ? AS o", path + ".param"), "ATTACH with a bound path was allowed");
        assert(refused(`ATTACH 'file:${path}.uri' AS o`), "ATTACH accepted a URI");
        // .immediate holds the write lock from the start, so another connection
        // cannot write in between.
        const other = new Database(path);
        db.transaction(() => {
            let busy;
            try { other.exec("INSERT INTO t VALUES ('racing')"); } catch (e) { busy = e; }
            assert(busy && busy.code.startsWith("SQLITE_5"), "immediate transaction did not take the write lock");
        }).immediate();
        other.close();
    }
    if (mode === "revoke") {
        const stmt = db.query("SELECT v FROM t");
        await revoke("read");
        assert(stmt.all()[0].v === "persisted", "open handle lost its access capability");
        let error;
        try { new Database(path); } catch (e) { error = e; }
        assert(error && error.code === "PERMISSION_DENIED", "new database ignored revoked grant");
    }
    db.close();
}
console.log("sqlite-file: passed " + mode);
