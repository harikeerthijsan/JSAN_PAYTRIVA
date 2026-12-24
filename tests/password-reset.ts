import assert from "node:assert/strict";
import type { PrismaClient } from "../src/generated/prisma/client";
import { createOpaqueToken, hashToken } from "../src/lib/security";

// A production server without email settings refuses recovery and never exposes a link, so the
// test issues the token itself and still covers the reset.
export async function resetTokenFrom(db: PrismaClient, response: Response, userId: string): Promise<string> {
  if (response.status === 503) {
    const token = createOpaqueToken();
    await db.accountToken.create({
      data: { userId, purpose: "PASSWORD_RESET", tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 30 * 60_000) },
    });
    return token;
  }
  assert.equal(response.status, 200);
  const recovery = await response.json() as { developmentUrl?: string };
  assert.ok(recovery.developmentUrl, "development password reset should expose its URL");
  const token = new URLSearchParams(new URL(recovery.developmentUrl).hash.slice(1)).get("token");
  assert.ok(token);
  return token;
}
