import { env } from "@/lib/env";
import type { EmailMessage, EmailProvider, EmailResult } from "./types";

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  private apiKey: string;
  private from: string;

  constructor(apiKey?: string, from?: string) {
    this.apiKey = apiKey || env().resendApiKey;
    this.from = from || env().emailFrom;
  }

  async send(msg: EmailMessage): Promise<EmailResult> {
    if (!this.apiKey) {
      return { ok: false, error: "RESEND_API_KEY is not configured." };
    }

    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: this.from,
          to: [msg.to],
          subject: msg.subject,
          html: msg.html,
          text: msg.text || undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = data.message || `Resend API returned status ${res.status}`;
        console.error("[Resend Error]", errMsg);
        return { ok: false, error: errMsg };
      }

      return { ok: true, messageId: data.id };
    } catch (err: any) {
      console.error("[Resend Network Error]", err.message);
      return { ok: false, error: err.message };
    }
  }

  async checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    if (!this.apiKey) {
      return { ok: false, latencyMs: 0, error: "RESEND_API_KEY missing" };
    }
    try {
      const res = await fetch("https://api.resend.com/api-keys", {
        method: "GET",
        headers: { "Authorization": `Bearer ${this.apiKey}` },
      });
      return { ok: res.ok, latencyMs: Date.now() - start };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - start, error: e.message };
    }
  }
}
