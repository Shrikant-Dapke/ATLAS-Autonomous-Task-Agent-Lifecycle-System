import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface DeviceIdentity {
  publicKeyBase64: string;
  keyFingerprint: string;
  signChallenge(nonce: string, deviceId: string, ticketHash: string): string;
}

interface StoredKeyFile {
  version: 1;
  encrypted: boolean;
  publicKeyBase64: string;
  privateKeyData: string;
}

const ED25519_SPKI_PREFIX_LEN = 12; // 12-byte ASN.1 SPKI header before 32-byte raw Ed25519 key

export function createEphemeralEd25519Identity(): DeviceIdentity {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const rawPub = spki.subarray(ED25519_SPKI_PREFIX_LEN);
  const publicKeyBase64 = rawPub.toString("base64");
  const keyFingerprint = crypto.createHash("sha256").update(rawPub).digest("hex");

  return {
    publicKeyBase64,
    keyFingerprint,
    signChallenge(nonce: string, deviceId: string, ticketHash: string): string {
      const msg = Buffer.from(`atlas-bridge-auth:v1:${nonce}:${deviceId}:${ticketHash}`, "utf8");
      return crypto.sign(null, msg, privateKey).toString("base64");
    },
  };
}

export async function loadOrCreateDeviceIdentity(
  userDataDir: string,
  safeStorage?: SafeStorageLike,
  options: { allowUnencryptedFallback?: boolean } = {},
): Promise<DeviceIdentity> {
  const keyFilePath = path.join(userDataDir, "atlas-device-identity.json");
  await fs.mkdir(userDataDir, { recursive: true });

  try {
    const raw = await fs.readFile(keyFilePath, "utf8");
    const parsed = JSON.parse(raw) as StoredKeyFile;
    if (parsed.version === 1 && parsed.publicKeyBase64 && parsed.privateKeyData) {
      let privatePem: string;
      if (parsed.encrypted) {
        if (!safeStorage?.isEncryptionAvailable()) {
          throw new Error("OS safeStorage unavailable to decrypt device identity");
        }
        privatePem = safeStorage.decryptString(Buffer.from(parsed.privateKeyData, "base64"));
      } else {
        privatePem = Buffer.from(parsed.privateKeyData, "base64").toString("utf8");
      }
      const privateKey = crypto.createPrivateKey(privatePem);
      const rawPub = Buffer.from(parsed.publicKeyBase64, "base64");
      const keyFingerprint = crypto.createHash("sha256").update(rawPub).digest("hex");
      return {
        publicKeyBase64: parsed.publicKeyBase64,
        keyFingerprint,
        signChallenge(nonce: string, deviceId: string, ticketHash: string): string {
          const msg = Buffer.from(
            `atlas-bridge-auth:v1:${nonce}:${deviceId}:${ticketHash}`,
            "utf8",
          );
          return crypto.sign(null, msg, privateKey).toString("base64");
        },
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const rawPub = spki.subarray(ED25519_SPKI_PREFIX_LEN);
  const publicKeyBase64 = rawPub.toString("base64");
  const keyFingerprint = crypto.createHash("sha256").update(rawPub).digest("hex");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const canEncrypt = Boolean(safeStorage?.isEncryptionAvailable());
  if (!canEncrypt && !options.allowUnencryptedFallback) {
    throw new Error("OS safeStorage encryption is required to store device identity.");
  }
  const stored: StoredKeyFile = {
    version: 1,
    encrypted: canEncrypt,
    publicKeyBase64,
    privateKeyData: canEncrypt
      ? safeStorage!.encryptString(privatePem).toString("base64")
      : Buffer.from(privatePem, "utf8").toString("base64"),
  };

  await fs.writeFile(keyFilePath, JSON.stringify(stored, null, 2), { mode: 0o600 });
  return {
    publicKeyBase64,
    keyFingerprint,
    signChallenge(nonce: string, deviceId: string, ticketHash: string): string {
      const msg = Buffer.from(`atlas-bridge-auth:v1:${nonce}:${deviceId}:${ticketHash}`, "utf8");
      return crypto.sign(null, msg, privateKey).toString("base64");
    },
  };
}
