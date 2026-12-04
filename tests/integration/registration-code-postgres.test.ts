import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { buildApp } from "../../apps/api/src/app";
import { finishRegistrationCode, reserveAccountEmail } from "../../src/modules/access/email-sql";
import { tokenHash } from "../../src/modules/access/sql";
import { testDatabase } from "../helpers/database";

const origin = "https://registration.example.test";
const secret = "registration-code-fixture-session-secret";
const key = createHmac("sha256", secret).update("siftline.registration-code.v1").digest();
const password = "a-long-unique-registration-password";

test("PG16 registration codes commit failed attempts, expire, replace only on accepted resend, and recheck eligibility", async (t) => {
  const db = await testDatabase();
  const sent = new Map<string, string>();
  const app = await buildApp({ pool: db.pool, sessionSecret: secret, origin, accountEmail: {
    publicRegistration: true,
    provider: { siteKey: "fixture", verify: async () => true,
      send: async (email, _purpose, code) => { sent.set(email, code); return true; } },
  } });
  t.after(async () => { await app.close(); await db.close(); });
  let request = 0;
  const post = (url: string, payload: object, headers = { origin }) => app.inject({
    method: "POST", url: "/v1/auth/email/register/" + url, payload, headers,
    remoteAddress: `192.0.2.${++request}`,
  });
  const start = async (email: string, invite?: string) => {
    const response = await post("start", { email, invite, proof: "fixture" });
    assert.equal(response.statusCode, 202, response.body);
    assert.equal(response.json().accepted, true);
    assert.match(response.json().challengeId, /^[A-Za-z0-9_-]{43}$/);
    return { challengeId: response.json().challengeId, code: sent.get(email)!, password };
  };
  const original = await start("attempts@example.test");
  const wrong = original.code === "000000" ? "000001" : "000000";
  const failures = await Promise.all(Array.from({ length: 5 }, () => post("finish", { ...original, code: wrong, password: "short" })));
  assert.ok(failures.every(r => r.statusCode === 422 && r.json().error.message === "Invalid or expired registration code"));
  assert.equal((await db.pool.query("SELECT attempts_remaining FROM app_auth_challenge WHERE challenge_id=$1", [original.challengeId])).rows[0].attempts_remaining, 0);
  assert.equal((await post("finish", original)).statusCode, 422);
  const resend = await start("resend@example.test");
  const rejected = await start("resend@example.test");
  assert.notEqual(rejected.challengeId, resend.challengeId);
  assert.equal((await db.pool.query("SELECT consumed_at FROM app_auth_challenge WHERE challenge_id=$1", [resend.challengeId])).rows[0].consumed_at, null);
  await db.pool.query("UPDATE app_auth_challenge SET created_at=created_at-interval '3 minutes' WHERE email='resend@example.test'");
  const replacement = await start("resend@example.test");
  assert.equal((await post("finish", resend)).statusCode, 422);
  assert.equal((await post("finish", { ...replacement, password: "short" })).statusCode, 422);
  assert.equal((await post("finish", replacement)).statusCode, 200);
  assert.equal((await start("resend@example.test")).code, replacement.code);
  const expired = await start("expired@example.test");
  await db.pool.query("UPDATE app_auth_challenge SET created_at=created_at-interval '16 minutes',expires_at=NOW()-interval '1 minute' WHERE challenge_id=$1", [expired.challengeId]);
  assert.equal((await post("finish", expired)).statusCode, 422);
  const closed = await start("closed@example.test");
  await assert.rejects(finishRegistrationCode(db.pool, key, closed.challengeId, closed.code, password, "fixture", { publicRegistration: false }), { statusCode: 422 });
  await assert.rejects(finishRegistrationCode(db.pool, Buffer.alloc(32), closed.challengeId, closed.code, password, "fixture", { publicRegistration: true }), { statusCode: 422 });
  for (const headers of [{ origin: "https://other.example.test" }, { origin, authorization: "Bearer " + randomBytes(32).toString("base64url") }]) {
    assert.equal((await post("finish", closed, headers)).statusCode, 403);
  }
  assert.equal((await post("finish", { token: randomBytes(32).toString("base64url"), password })).statusCode, 400);

  const inviteCode = "registration-invite";
  const invite = (await db.pool.query(
    `INSERT INTO app_invite(id,code_hash,status,role_on_accept,max_uses,recipient_email)
     VALUES(gen_random_uuid(),$1,'active','admin',1,'invite@example.test') RETURNING id`, [tokenHash(inviteCode)],
  )).rows[0];
  const invited = await start("invite@example.test", inviteCode);
  await db.pool.query("UPDATE app_invite SET status='disabled' WHERE id=$1", [invite.id]);
  assert.equal((await post("finish", invited)).statusCode, 422);
  assert.equal((await db.pool.query("SELECT id FROM app_user WHERE email='invite@example.test'")).rowCount, 0);
  assert.equal((await db.pool.query("SELECT used_count FROM app_invite WHERE id=$1", [invite.id])).rows[0].used_count, 0);
  await db.pool.query("UPDATE app_invite SET status='active' WHERE id=$1", [invite.id]);
  // A write failure must roll back account, password, invitation and challenge together.
  await db.pool.query(`CREATE FUNCTION reject_registration_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action='auth.email_registered' THEN RAISE EXCEPTION 'fixture audit failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_registration_audit BEFORE INSERT ON app_audit_log FOR EACH ROW EXECUTE FUNCTION reject_registration_audit()`);
  assert.equal((await post("finish", invited)).statusCode, 500);
  assert.equal((await db.pool.query("SELECT id FROM app_user WHERE email='invite@example.test'")).rowCount, 0);
  assert.equal((await db.pool.query("SELECT used_count FROM app_invite WHERE id=$1", [invite.id])).rows[0].used_count, 0);
  await db.pool.query("DROP TRIGGER reject_registration_audit ON app_audit_log");
  const completed = await Promise.all([post("finish", invited), post("finish", invited)]);
  assert.deepEqual(completed.map(r => r.statusCode).sort(), [200, 422]);
  assert.equal((await db.pool.query("SELECT role FROM app_user WHERE email='invite@example.test'")).rows[0].role, "admin");
  assert.equal((await db.pool.query("SELECT used_count FROM app_invite WHERE id=$1", [invite.id])).rows[0].used_count, 1);
});

test("PG16 shared mail slots precede reservations; sends are asynchronous and shutdown drains without replay", { timeout: 15_000 }, async (t) => {
  const db = await testDatabase();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let sends = 0;
  const app = await buildApp({ pool: db.pool, sessionSecret: secret, origin, accountEmail: {
    publicRegistration: true,
    provider: { siteKey: "fixture", verify: async () => true,
      send: async () => { sends++; await blocked; return false; } },
  } });
  t.after(async () => { release(); await app.close(); await db.close(); });
  const start = (email: string, purpose = "register") => app.inject({ method: "POST",
    url: `/v1/auth/email/${purpose}/start`, headers: { origin }, payload: { email, proof: "fixture" } });
  const replies = await Promise.all([start("first@example.test"), start("second@example.test"), start("third@example.test")]);
  assert.deepEqual(replies.map(r => r.statusCode).sort(), [202, 202, 503]);
  assert.equal((await start("missing@example.test", "reset")).statusCode, 503);
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_auth_challenge")).rows[0].n, 2);
  assert.equal(sends, 2);
  let closed = false;
  const closing = app.close().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  release();
  await closing;
  assert.equal(sends, 2);
});

test("PG16 mail reservations serialize recipient cooldown and the shared daily budget", async (t) => {
  const db = await testDatabase();
  t.after(db.close);
  const reserve = (email: string) => reserveAccountEmail(db.pool, "register", email, key, { publicRegistration: true });
  const duplicates = await Promise.all([reserve("same@example.test"), reserve("same@example.test")]);
  assert.equal(duplicates.filter(Boolean).length, 1);
  for (let n = 0; n < 2; n++) {
    await db.pool.query("UPDATE app_auth_challenge SET created_at=created_at-interval '3 minutes' WHERE email='same@example.test'");
    assert.ok(await reserve("same@example.test"));
  }
  await db.pool.query("UPDATE app_auth_challenge SET created_at=created_at-interval '3 minutes' WHERE email='same@example.test'");
  assert.equal(await reserve("same@example.test"), null);
  await db.pool.query(`INSERT INTO app_auth_challenge(token_hash,purpose,email,expires_at)
    SELECT md5(n::text)||md5(n::text),'register','budget-'||n||'@example.test',NOW()+interval '15 minutes'
    FROM generate_series(1,96) n`);
  const final = await Promise.all([reserve("last-one@example.test"), reserve("last-two@example.test")]);
  assert.equal(final.filter(Boolean).length, 1);
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_auth_challenge")).rows[0].n, 100);
});
