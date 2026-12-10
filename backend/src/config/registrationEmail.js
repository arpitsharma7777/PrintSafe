function registrationEmailConfig(env = process.env) {
  if (env.REGISTRATION_EMAIL_PROVIDER !== "brevo") throw new Error("REGISTRATION_EMAIL_PROVIDER must be brevo");
  if (!/^xkeysib-[A-Za-z0-9_-]{20,}$/.test(env.BREVO_API_KEY ?? "")) throw new Error("Invalid BREVO_API_KEY");
  const sender = env.BREVO_SENDER_EMAIL;
  if (!sender || sender.length > 255 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender)) {
    throw new Error("Invalid BREVO_SENDER_EMAIL");
  }
  const secret = env.REGISTRATION_OTP_SECRET;
  if (!/^[0-9a-f]{64}$/i.test(secret ?? "") || secret.toLowerCase() === env.JWT_SECRET?.toLowerCase()) {
    throw new Error("REGISTRATION_OTP_SECRET requires a separate 32-byte hexadecimal key");
  }
  const key = Buffer.from(secret, "hex");
  if (new Set(key).size < 16 || Array.from({ length: 16 }, (_, i) => i + 1)
    .some(period => key.every((byte, i) => byte === key[i % period]))) {
    throw new Error("REGISTRATION_OTP_SECRET has a weak pattern");
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("Email verification requires validated TLS");
  return { apiKey: env.BREVO_API_KEY, sender, key };
}

module.exports = { registrationEmailConfig };
