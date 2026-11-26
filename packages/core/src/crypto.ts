import {
  createCipheriv, createDecipheriv, createHash, randomBytes,
  scrypt as scryptCb, timingSafeEqual, type ScryptOptions,
} from "node:crypto";

/* ------------------------------------------------------------------
 *  Gizli değer şifreleme (sağlayıcı API anahtarları)
 *
 *  AES-256-GCM. Ana anahtar yalnızca sunucunun ortam değişkeninde
 *  (MASTER_KEY) durur; veritabanı tek başına sızsa bile sağlayıcı
 *  anahtarları okunamaz.
 *
 *  Biçim: v1:<iv b64>:<tag b64>:<şifreli b64>
 * ------------------------------------------------------------------ */

function masterKey(raw: string | undefined): Buffer {
  if (!raw) throw new Error("MASTER_KEY tanımlı değil");
  const t = raw.trim();
  let key: Buffer;
  if (/^[0-9a-f]{64}$/i.test(t)) key = Buffer.from(t, "hex");
  else key = Buffer.from(t, "base64");
  if (key.length !== 32) {
    throw new Error("MASTER_KEY 32 bayt olmalı (64 hex karakter). Üretmek için: openssl rand -hex 32");
  }
  return key;
}

export function assertMasterKey(raw: string | undefined): void {
  masterKey(raw);
}

export function encryptSecret(plain: string, rawKey: string | undefined): string {
  const key = masterKey(rawKey);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  const tag = c.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

export function decryptSecret(payload: string, rawKey: string | undefined): string {
  const [v, ivB, tagB, encB] = payload.split(":");
  if (v !== "v1" || !ivB || !tagB || !encB) throw new Error("Şifreli değer biçimi tanınmadı");
  const key = masterKey(rawKey);
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB, "base64"));
  d.setAuthTag(Buffer.from(tagB, "base64"));
  return Buffer.concat([d.update(Buffer.from(encB, "base64")), d.final()]).toString("utf8");
}

/* ------------------------------------------------------------------
 *  Parola (scrypt — Node'un kendi kütüphanesi, yerel derleme yok)
 *  Biçim: scrypt$N$r$p$<salt b64>$<hash b64>
 * ------------------------------------------------------------------ */

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 64 };

function scrypt(pw: string, salt: Buffer, keylen: number, o: ScryptOptions): Promise<Buffer> {
  return new Promise((res, rej) =>
    scryptCb(pw, salt, keylen, { ...o, maxmem: 128 * o.N! * o.r! * 2 }, (e, k) => (e ? rej(e) : res(k))));
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const k = await scrypt(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${k.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  const salt = Buffer.from(parts[4]!, "base64");
  const expected = Buffer.from(parts[5]!, "base64");
  if (!N || !r || !p || expected.length === 0) return false;
  const k = await scrypt(pw, salt, expected.length, { N, r, p });
  return k.length === expected.length && timingSafeEqual(k, expected);
}

/** Zamanlama saldırısına karşı: kullanıcı yokken de aynı süre harca */
export const DUMMY_PASSWORD_HASH =
  "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");

/* ------------------------------------------------------------------
 *  Anahtar ve oturum jetonları
 * ------------------------------------------------------------------ */

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function base62(len: number): string {
  // Reddetme örneklemesi: modulo yanlılığı olmasın
  let out = "";
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < 248) out += B62[b % 62];
      if (out.length === len) break;
    }
  }
  return out;
}

/**
 * Proje API anahtarı.
 *
 * "sk-" ile başlar: OpenAI kütüphaneleri ve bazı mevcut servisler
 * (Kuzeybatı AI dahil) anahtarın bu önekle başlamasını bekliyor.
 * Veritabanında yalnızca SHA-256 özeti tutulur.
 */
export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const key = `sk-aip-${base62(40)}`;
  return { key, prefix: key.slice(0, 14), hash: sha256(key) };
}
