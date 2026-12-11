import { randomBytes } from "node:crypto";
import { hashPassword, verifyPassword } from "../../lib/password.js";

/**
 * Chave de integração: "wqk_<prefixo>_<segredo>".
 * O prefixo (público) localiza o registro; o segredo só é conferido pelo hash argon2.
 */
export async function generateKey(): Promise<{ key: string; prefix: string; hash: string }> {
  const prefix = randomBytes(5).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const key = `wqk_${prefix}_${secret}`;
  return { key, prefix, hash: await hashPassword(key) };
}

export function prefixOf(key: string): string | null {
  const m = /^wqk_([0-9a-f]{10})_[A-Za-z0-9_-]{40,}$/.exec(key);
  return m ? m[1]! : null;
}

export function verifyKey(hash: string, key: string): Promise<boolean> {
  return verifyPassword(hash, key);
}
