import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export function equal(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}
export function verifyPassword(password: string, encoded: string) {
  const [, salt, digest] = encoded.split(":");
  return !!salt && !!digest && equal(scryptSync(password, salt, 64).toString("hex"), digest);
}
export function seal(text: string, key: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  return [
    iv.toString("hex"),
    "",
    Buffer.concat([cipher.update(text, "utf8"), cipher.final()]).toString("base64"),
    cipher.getAuthTag().toString("hex"),
  ].join(".");
}
export function unseal(text: string, key: string) {
  const [iv, , data, tag] = text.split(".");
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), Buffer.from(iv, "hex"));
  cipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([cipher.update(Buffer.from(data, "base64")), cipher.final()]).toString(
    "utf8",
  );
}
export const token = () => randomBytes(32).toString("base64url");
export const addressHash = (address: string, key: string) =>
  createHmac("sha256", key).update(address.trim().toLowerCase()).digest("hex");
export function optoutToken(contactId: string, secret: string) {
  return createHmac("sha256", secret).update(`optout:${contactId}`).digest("base64url");
}
export function verifyMeta(body: string, signature: string, secret: string) {
  return (
    !!secret &&
    equal(signature, `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`)
  );
}
export function redact(error: unknown) {
  // Do not log provider payloads, URLs, tokens, mailbox contents or SQL parameters.
  return error instanceof Error ? `${error.name}: operation failed` : "Operation failed";
}
export function csvCell(v: unknown) {
  const s = String(v ?? "");
  return `"${(/^[=+\-@\t\r]/.test(s) ? "'" : "") + s.replaceAll('"', '""')}"`;
}
