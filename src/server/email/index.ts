import { env } from "@/lib/env";
import type { EmailProvider } from "./types";
import { ResendEmailProvider } from "./resend";
import { SmtpEmailProvider } from "./smtp";
import { MockEmailProvider } from "./mock";

export * from "./types";
export * from "./resend";
export * from "./smtp";
export * from "./mock";
export * from "./templates/admin-verification";
export * from "./templates/admin-invitation";
export * from "./templates/password-reset";
export * from "./templates/order-confirmation";

let cachedEmailProvider: EmailProvider | null = null;

export function getEmailProvider(): EmailProvider {
  const providerType = env().emailProvider;
  if (!cachedEmailProvider || cachedEmailProvider.name !== providerType) {
    if (providerType === "resend") {
      cachedEmailProvider = new ResendEmailProvider();
    } else if (providerType === "smtp") {
      cachedEmailProvider = new SmtpEmailProvider();
    } else {
      cachedEmailProvider = new MockEmailProvider();
    }
  }
  return cachedEmailProvider;
}
