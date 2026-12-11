import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";

/**
 * Criptografia simétrica AES-256-GCM para dados guardados no banco
 * (credenciais da sessão do WhatsApp). A chave de 32 bytes é derivada
 * de ENCRYPTION_KEY com SHA-256.
 *
 * Formato: v1:<iv base64>:<tag base64>:<conteúdo base64>
 */
export class Encryptor {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (!secret || secret.length < 32) throw new Error("ENCRYPTION_KEY precisa ter pelo menos 32 caracteres");
    this.key = createHash("sha256").update(secret, "utf8").digest();
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString("base64"), tag.toString("base64"), data.toString("base64")].join(":");
  }

  /** Mesma criptografia para bytes (PDF): saída = iv (12) + tag (16) + conteúdo. */
  encryptBuffer(plain: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  }

  decryptBuffer(payload: Buffer): Buffer {
    if (payload.length < 28) throw new Error("Dado criptografado inválido");
    const decipher = createDecipheriv("aes-256-gcm", this.key, payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]);
  }

  decrypt(payload: string): string {
    const [version, iv, tag, data] = payload.split(":");
    if (version !== VERSION || !iv || !tag || data === undefined) throw new Error("Dado criptografado inválido");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  }
}
