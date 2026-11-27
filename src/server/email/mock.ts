import type { EmailMessage, EmailProvider, EmailResult } from "./types";

export class MockEmailProvider implements EmailProvider {
  readonly name = "mock";
  public sentMessages: EmailMessage[] = [];

  async send(msg: EmailMessage): Promise<EmailResult> {
    this.sentMessages.push(msg);
    const id = `mock-email-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`[MOCK EMAIL SENT to ${msg.to}] Subject: "${msg.subject}"`);
    return { ok: true, messageId: id };
  }

  async checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    return { ok: true, latencyMs: 1 };
  }
}
