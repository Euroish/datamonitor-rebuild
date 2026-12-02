import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { KaixContentConnector } from "../../src/connectors/reddit/kaix-content.connector";
import { bootstrapOwner, hashPassword } from "../../src/modules/access/sql";
import { testDatabase } from "../helpers/database";

const origin = "http://audit.test";
const password = "audit-fixture-password";

test("PG16 machine key and collection schedule audits commit with their writes", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  await bootstrapOwner(db.pool, password, "owner@audit.test");
  const adminId = randomUUID();
  const viewerId = randomUUID();
  await db.pool.query(
    `INSERT INTO app_user(id,email,role,status) VALUES
      ($1,'admin@audit.test','admin','active'),($2,'viewer@audit.test','viewer','active')`,
    [adminId, viewerId],
  );
  const hash = await hashPassword(password);
  await db.pool.query(
    `INSERT INTO app_user_password(user_id,password_hash,password_algo)
     VALUES ($1,$3,'scrypt'),($2,$3,'scrypt')`, [adminId, viewerId, hash],
  );
  const app = await buildApp({ pool: db.pool, origin, secureCookies: false,
    sessionSecret: "audit-fixture-secret-".repeat(2), providers: [new KaixContentConnector({ networkEnabled: false })] });
  t.after(() => app.close());
  const login = async (email: string) => {
    const response = await app.inject({ method: "POST", url: "/v1/auth/login", headers: { origin }, payload: { email, password } });
    assert.equal(response.statusCode, 200, response.body);
    return { headers: { origin, cookie: String(response.headers["set-cookie"]).split(";")[0] }, user: response.json().user };
  };
  const owner = await login("owner@audit.test");
  const admin = await login("admin@audit.test");
  const viewer = await login("viewer@audit.test");

  await t.test("machine keys audit successful, owned writes only and roll back on audit failure", async () => {
    const keyInput = { label: "private-label-fixture", scopes: ["read"], allowedSourceIds: [] as string[], expiresInDays: 1 };
    const issue = (headers: typeof owner.headers, payload = keyInput) =>
      app.inject({ method: "POST", url: "/v1/access/keys", headers, payload });
    const revoke = (headers: typeof owner.headers, id: string) =>
      app.inject({ method: "DELETE", url: `/v1/access/keys/${id}`, headers });
    const events = async () => (await db.pool.query(
      `SELECT actor_user_id,actor_type,action,resource_type,resource_id,meta_json,request_id,outcome,completed_at
       FROM app_audit_log WHERE action LIKE 'auth.machine_key.%' ORDER BY created_at,id`,
    )).rows;

    assert.equal((await issue(viewer.headers)).statusCode, 403);
    assert.equal((await issue(owner.headers, { ...keyInput, scopes: ["ingest"] })).statusCode, 422);
    assert.equal((await issue(owner.headers, { ...keyInput, allowedSourceIds: [randomUUID()] })).statusCode, 422);
    assert.deepEqual(await events(), []);

    const issued = await issue(owner.headers);
    assert.equal(issued.statusCode, 200, issued.body);
    const key = issued.json<{ id: string; token: string }>();
    const machine = { authorization: `Bearer ${key.token}`, origin };
    const saved = (await db.pool.query("SELECT token_hash FROM app_session WHERE id=$1", [key.id])).rows[0];
    assert.ok(saved);
    let entries = await events();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].action, "auth.machine_key.created");
    assert.equal(entries[0].actor_user_id, owner.user.userId);
    assert.equal(entries[0].actor_type, "session");
    assert.equal(entries[0].resource_type, "session");
    assert.equal(entries[0].resource_id, key.id);
    assert.equal(entries[0].outcome, "succeeded");
    assert.ok(entries[0].request_id && entries[0].completed_at);
    assert.equal((await app.inject({ url: "/v1/sources", headers: machine })).statusCode, 200);
    assert.equal((await app.inject({ method: "POST", url: "/v1/access/keys", headers: machine, payload: keyInput })).statusCode, 403);
    assert.equal((await app.inject({ method: "DELETE", url: `/v1/access/keys/${key.id}`, headers: machine })).statusCode, 403);

    assert.equal((await revoke(admin.headers, key.id)).statusCode, 200);
    assert.equal((await revoke(owner.headers, randomUUID())).statusCode, 200);
    assert.equal((await revoke(owner.headers, owner.user.sessionId)).statusCode, 200);
    assert.equal((await revoke(viewer.headers, key.id)).statusCode, 403);
    assert.equal((await db.pool.query("SELECT 1 FROM app_session WHERE id=$1", [key.id])).rowCount, 1);
    assert.equal((await events()).length, 1);

    await db.pool.query(`CREATE FUNCTION fail_machine_key_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action LIKE 'auth.machine_key.%' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$`);
    await db.pool.query("CREATE TRIGGER fail_machine_key_audit BEFORE INSERT ON app_audit_log FOR EACH ROW EXECUTE FUNCTION fail_machine_key_audit()");
    assert.equal((await issue(owner.headers)).statusCode, 500);
    assert.equal((await revoke(owner.headers, key.id)).statusCode, 500);
    assert.equal((await db.pool.query("SELECT 1 FROM app_session WHERE user_id=$1 AND client_kind='machine'", [owner.user.userId])).rowCount, 1);
    assert.equal((await app.inject({ url: "/v1/sources", headers: machine })).statusCode, 200);
    assert.equal((await events()).length, 1);
    await db.pool.query("DROP TRIGGER fail_machine_key_audit ON app_audit_log");

    assert.equal((await revoke(owner.headers, key.id)).statusCode, 200);
    assert.equal((await revoke(owner.headers, key.id)).statusCode, 200);
    assert.equal((await app.inject({ url: "/v1/sources", headers: machine })).statusCode, 401);
    entries = await events();
    assert.equal(entries.length, 2);
    assert.equal(entries[1].action, "auth.machine_key.revoked");
    assert.equal(entries[1].actor_user_id, owner.user.userId);
    assert.equal(entries[1].resource_type, "session");
    assert.equal(entries[1].resource_id, key.id);
    assert.ok(entries[1].request_id && entries[1].completed_at);
    const audit = JSON.stringify(entries);
    for (const secret of [key.token, saved.token_hash, keyInput.label]) assert.equal(audit.includes(secret), false);
  });

  await t.test("manual source schedules are audited without auditing ordinary edits", async () => {
    const sourceInput = { label: "Audit schedule", platform: "reddit", primaryProvider: "kaix", deliveryMode: "pull",
      target: { type: "search", query: "audit-schedule" }, contentKind: "post" };
    const create = (payload: object) => app.inject({ method: "POST", url: "/v1/sources", headers: owner.headers, payload });
    const patch = (id: string, payload: object, headers = owner.headers) =>
      app.inject({ method: "PATCH", url: `/v1/sources/${id}`, headers, payload });
    const events = async () => (await db.pool.query(
      "SELECT actor_user_id,action,resource_id FROM app_audit_log WHERE action='source.schedule.updated' ORDER BY created_at,id",
    )).rows;
    const created = await create(sourceInput);
    assert.equal(created.statusCode, 200, created.body);
    const id = created.json().source.id as string;
    assert.deepEqual(await events(), []);
    assert.equal((await patch(id, { revision: 1, schedule: { enabled: true } }, viewer.headers)).statusCode, 403);
    assert.equal((await patch(id, { revision: 2, schedule: { enabled: true } })).statusCode, 409);
    assert.deepEqual(await events(), []);
    assert.equal((await patch(id, { revision: 1, label: "Ordinary edit" })).statusCode, 200);
    assert.deepEqual(await events(), []);
    assert.equal((await patch(id, { revision: 2, schedule: { enabled: true, cadenceSeconds: 3600, pageSize: 5 } })).statusCode, 200);
    const scheduled = await create({ ...sourceInput, label: "Scheduled source", target: { type: "search", query: "audit-scheduled-create" }, schedule: { enabled: true } });
    assert.equal(scheduled.statusCode, 200, scheduled.body);
    const scheduledId = scheduled.json().source.id as string;
    assert.deepEqual(await events(), [
      { actor_user_id: owner.user.userId, action: "source.schedule.updated", resource_id: id },
      { actor_user_id: owner.user.userId, action: "source.schedule.updated", resource_id: scheduledId },
    ]);

    await db.pool.query(`CREATE FUNCTION fail_schedule_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='source.schedule.updated' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$`);
    await db.pool.query("CREATE TRIGGER fail_schedule_audit BEFORE INSERT ON app_audit_log FOR EACH ROW EXECUTE FUNCTION fail_schedule_audit()");
    const before = (await db.pool.query("SELECT schedule,revision,next_due_at FROM collection_source WHERE id=$1", [id])).rows[0];
    assert.equal((await patch(id, { revision: 3, schedule: { enabled: false } })).statusCode, 500);
    assert.deepEqual((await db.pool.query("SELECT schedule,revision,next_due_at FROM collection_source WHERE id=$1", [id])).rows[0], before);
    const failed = await create({ ...sourceInput, label: "Failed scheduled source", target: { type: "search", query: "audit-failed-create" }, schedule: { enabled: true } });
    assert.equal(failed.statusCode, 500);
    assert.equal((await db.pool.query("SELECT 1 FROM collection_source WHERE label='Failed scheduled source'")).rowCount, 0);
    assert.equal((await events()).length, 2);
  });
});
