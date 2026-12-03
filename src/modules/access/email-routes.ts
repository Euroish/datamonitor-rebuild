import { createHmac, randomBytes } from "node:crypto";
import { Type } from "@sinclair/typebox";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  AccountEmailFinish, AccountEmailStart, AccountPasswordChange, AccountToken,
  AccountRegistrationAccepted, AccountRegistrationFinish,
} from "../../../packages/contracts/src/access";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import type { AccountEmailProvider, AccountEmailPurpose } from "./email-provider";
import { finishAccountEmail, finishRegistrationCode, replaceAccountPassword, reserveAccountEmail } from "./email-sql";
import { hashPassword, verifyLoginPassword } from "./password";
import { checkNewPassword } from "./password-policy";

export const accountPublicPosts = new Set([
  "/v1/auth/email/register/start", "/v1/auth/email/register/finish",
  "/v1/auth/email/reset/start", "/v1/auth/email/reset/finish", "/v1/auth/email/verify/finish",
]);

const rate = { rateLimit: { max: 8, timeWindow: "15 minutes" } };
const publicAuth = { auth: { access: "public" as const, browserOnly: true, credentialSubmission: true } };
const viewerWriteAuth = { auth: { access: "viewer_write" as const, browserOnly: true } };

export async function emailRoutes(
  app: FastifyInstance, pool: Pool, provider: AccountEmailProvider,
  options: { publicRegistration: boolean; strongerPasswords?: boolean; sessionSecret: string },
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const registrationKey = createHmac("sha256", options.sessionSecret).update("siftline.registration-code.v1").digest();
  const deliveries = new Set<Promise<void>>();
  let sending = 0;
  app.addHook("onClose", async () => { await Promise.allSettled(deliveries); });
  async function send(purpose: AccountEmailPurpose, email: string, fields: { inviteCode?: string; userId?: string }) {
    if (sending >= 2) fail(503, "Email temporarily busy");
    sending++;
    let reserved;
    try {
      reserved = await reserveAccountEmail(pool, purpose, email, registrationKey, { ...fields, publicRegistration: options.publicRegistration });
    } catch (error) {
      sending--;
      throw error;
    }
    if (reserved) {
      const warn = (classification: string) => {
        app.log.warn({ event: "auth.transactional_email_unavailable", purpose, classification });
      };
      const delivery = Promise.resolve().then(() => provider.send(email, purpose, reserved.token, reserved.requestKey))
        .then((ok) => { if (!ok) warn("delivery_failed"); }, () => warn("delivery_failed"))
        .finally(() => { sending--; deliveries.delete(delivery); });
      deliveries.add(delivery);
    } else {
      sending--;
    }
    return reserved?.challengeId ?? null;
  }

  api.post("/v1/auth/email/register/start", {
    bodyLimit: 8192, config: { ...rate, ...publicAuth },
    schema: { body: AccountEmailStart, response: { 202: AccountRegistrationAccepted } },
  }, async ({ body }, reply) => {
    if (!await provider.verify(body.proof, "register")) fail(422, "Verification did not pass");
    const challengeId = await send("register", body.email.toLowerCase(), { inviteCode: body.invite });
    return reply.code(202).send({ accepted: true, challengeId: challengeId ?? randomBytes(32).toString("base64url") });
  });
  api.post("/v1/auth/email/register/finish", {
    bodyLimit: 8192, config: { ...rate, ...publicAuth }, schema: { body: AccountRegistrationFinish },
  }, async ({ body, id }) => {
    await finishRegistrationCode(pool, registrationKey, body.challengeId, body.code, body.password, id, options);
    return { completed: true };
  });
  api.post("/v1/auth/email/reset/start", {
    bodyLimit: 8192, config: { ...rate, ...publicAuth }, schema: { body: AccountEmailStart },
  }, async ({ body }) => {
    if (!await provider.verify(body.proof, "reset")) fail(422, "Verification did not pass");
    await send("reset", body.email.toLowerCase(), {});
    return { accepted: true };
  });
  api.post("/v1/auth/email/reset/finish", {
    bodyLimit: 8192, config: { ...rate, ...publicAuth }, schema: { body: AccountEmailFinish },
  }, async ({ body, id }) => {
    await finishAccountEmail(pool, "reset", body.token, id, { ...options, password: body.password });
    return { completed: true };
  });
  api.post("/v1/auth/email/verify/start", {
    bodyLimit: 8192,
    config: { ...rate, ...viewerWriteAuth },
    schema: { body: Type.Object({ proof: AccountEmailStart.properties.proof }, { additionalProperties: false }) },
  }, async ({ actor, body }) => {
    if (!await provider.verify(body.proof, "verify")) fail(422, "Verification did not pass");
    await send("verify", actor!.email, { userId: actor!.userId });
    return { accepted: true };
  });
  api.post("/v1/auth/email/verify/finish", {
    bodyLimit: 8192,
    config: { ...rate, ...publicAuth },
    schema: { body: Type.Object({ token: AccountToken }, { additionalProperties: false }) },
  }, async ({ body, id }) => {
    await finishAccountEmail(pool, "verify", body.token, id);
    return { completed: true };
  });
  api.post("/v1/auth/password/change", { bodyLimit: 8192, config: { ...rate, ...viewerWriteAuth }, schema: { body: AccountPasswordChange } }, async ({ actor, body, id }) => {
    if (actor!.role !== "viewer") fail(403, "Privileged accounts require the administrator recovery process");
    checkNewPassword(body.password, actor!.email);
    const user = (await pool.query<{ credential_version: number; password_hash: string }>(
      `SELECT u.credential_version, p.password_hash FROM app_user u JOIN app_user_password p ON p.user_id=u.id
       JOIN app_session s ON s.user_id=u.id AND s.credential_version=u.credential_version
       WHERE u.id=$1 AND s.id=$2 AND u.role='viewer' AND u.status='active'`, [actor!.userId, actor!.sessionId],
    )).rows[0];
    if (!user || !await verifyLoginPassword(body.currentPassword, user.password_hash, Boolean(options.strongerPasswords)))
      fail(401, "Invalid current password");
    const hash = await hashPassword(body.password, options.strongerPasswords);
    await transaction(pool, async (client) => {
      const locked = await client.query(
        `SELECT id FROM app_user WHERE id=$1 AND credential_version=$2 AND role='viewer' AND status='active'
         AND EXISTS (SELECT 1 FROM app_session WHERE id=$3 AND user_id=$1 AND expires_at>NOW()) FOR UPDATE`,
        [actor!.userId, user.credential_version, actor!.sessionId],
      );
      if (!locked.rowCount) fail(401, "Session expired");
      await replaceAccountPassword(client, actor!.userId, hash, "auth.password_changed", id);
    });
    return { completed: true };
  });
}
