import { describe, expect, it } from "vitest";
import { Encryptor } from "../src/lib/crypto.js";

const key = "chave-de-teste-com-mais-de-32-caracteres!";

describe("criptografia da sessão", () => {
  it("criptografa e descriptografa", () => {
    const e = new Encryptor(key);
    const secret = JSON.stringify({ noiseKey: "segredo", n: 42 });
    const enc = e.encrypt(secret);
    expect(enc).toMatch(/^v1:/);
    expect(enc).not.toContain("segredo");
    expect(e.decrypt(enc)).toBe(secret);
  });

  it("gera um resultado diferente a cada vez (IV aleatório)", () => {
    const e = new Encryptor(key);
    expect(e.encrypt("abc")).not.toBe(e.encrypt("abc"));
  });

  it("não abre com outra chave", () => {
    const enc = new Encryptor(key).encrypt("abc");
    expect(() => new Encryptor(`${key}-outra`).decrypt(enc)).toThrow();
  });

  it("detecta adulteração", () => {
    const e = new Encryptor(key);
    const [v, iv, tag, data] = e.encrypt("conteúdo original").split(":");
    const tampered = Buffer.from(data!, "base64");
    tampered[0] = tampered[0]! ^ 0xff;
    expect(() => e.decrypt([v, iv, tag, tampered.toString("base64")].join(":"))).toThrow();
  });

  it("recusa chave curta", () => {
    expect(() => new Encryptor("curta")).toThrow(/32 caracteres/);
  });

  it("criptografa bytes (PDF), sem deixar o conteúdo à mostra, e detecta adulteração", () => {
    const e = new Encryptor(key);
    const pdf = Buffer.from("%PDF-1.4 conteúdo da proposta");
    const enc = e.encryptBuffer(pdf);
    expect(enc.toString("latin1")).not.toContain("%PDF-");
    expect(e.decryptBuffer(enc).equals(pdf)).toBe(true);
    expect(() => new Encryptor(`${key}-outra`).decryptBuffer(enc)).toThrow();
    enc[enc.length - 1] = enc[enc.length - 1]! ^ 0xff;
    expect(() => e.decryptBuffer(enc)).toThrow();
    expect(() => e.decryptBuffer(Buffer.alloc(10))).toThrow();
  });
});
