import net from "node:net";
import tls from "node:tls";
import { env } from "@/lib/env";
import type { EmailMessage, EmailProvider, EmailResult } from "./types";

/**
 * Standard RFC 5321 SMTP Client using native Node.js socket/tls (no external nodemailer dependency needed).
 */
export class SmtpEmailProvider implements EmailProvider {
  readonly name = "smtp";
  private host: string;
  private port: number;
  private user: string;
  private pass: string;
  private secure: boolean;
  private from: string;

  constructor() {
    const e = env();
    this.host = e.smtpHost;
    this.port = e.smtpPort;
    this.user = e.smtpUser;
    this.pass = e.smtpPass;
    this.secure = e.smtpSecure || this.port === 465;
    this.from = e.emailFrom;
  }

  async send(msg: EmailMessage): Promise<EmailResult> {
    if (!this.host) {
      return { ok: false, error: "SMTP_HOST is not configured." };
    }

    return new Promise((resolve) => {
      let resolved = false;
      const finish = (result: EmailResult) => {
        if (!resolved) {
          resolved = true;
          try { socket.end(); } catch {}
          resolve(result);
        }
      };

      const socket: net.Socket = this.secure
        ? tls.connect({ host: this.host, port: this.port })
        : net.connect({ host: this.host, port: this.port });

      socket.setTimeout(15_000);
      socket.on("timeout", () => finish({ ok: false, error: "SMTP connection timed out." }));
      socket.on("error", (err: Error) => finish({ ok: false, error: `SMTP error: ${err.message}` }));

      let step = 0;
      let buf = "";

      socket.on("data", (chunk: Buffer) => {
        buf += chunk.toString();
        const lines = buf.split("\r\n");
        if (lines.length <= 1) return;
        const lastLine = lines[lines.length - 2];
        const code = parseInt(lastLine.slice(0, 3), 10);
        buf = lines[lines.length - 1];

        if (code >= 400) {
          return finish({ ok: false, error: `SMTP server returned error: ${lastLine}` });
        }

        try {
          if (step === 0 && code === 220) {
            step = 1;
            socket.write(`EHLO ${this.host}\r\n`);
          } else if (step === 1 && code === 250) {
            if (this.user && this.pass) {
              step = 2;
              socket.write("AUTH LOGIN\r\n");
            } else {
              step = 4;
              const senderEmail = this.from.match(/<([^>]+)>/)?.[1] || this.from;
              socket.write(`MAIL FROM:<${senderEmail}>\r\n`);
            }
          } else if (step === 2 && code === 334) {
            step = 3;
            socket.write(Buffer.from(this.user).toString("base64") + "\r\n");
          } else if (step === 3 && code === 334) {
            step = 4;
            socket.write(Buffer.from(this.pass).toString("base64") + "\r\n");
          } else if (step === 4 && (code === 235 || code === 250)) {
            step = 5;
            const senderEmail = this.from.match(/<([^>]+)>/)?.[1] || this.from;
            socket.write(`MAIL FROM:<${senderEmail}>\r\n`);
          } else if (step === 5 && code === 250) {
            step = 6;
            socket.write(`RCPT TO:<${msg.to}>\r\n`);
          } else if (step === 6 && code === 250) {
            step = 7;
            socket.write("DATA\r\n");
          } else if (step === 7 && code === 354) {
            step = 8;
            const emailContent = [
              `From: ${this.from}`,
              `To: ${msg.to}`,
              `Subject: ${msg.subject}`,
              "MIME-Version: 1.0",
              "Content-Type: text/html; charset=UTF-8",
              "",
              msg.html,
              "\r\n.",
            ].join("\r\n");
            socket.write(emailContent + "\r\n");
          } else if (step === 8 && code === 250) {
            step = 9;
            socket.write("QUIT\r\n");
            finish({ ok: true, messageId: lastLine });
          }
        } catch (e: any) {
          finish({ ok: false, error: e.message });
        }
      });
    });
  }

  async checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    if (!this.host) return { ok: false, latencyMs: 0, error: "SMTP_HOST missing" };
    return new Promise((resolve) => {
      const onConnect = () => {
        socket.end();
        resolve({ ok: true, latencyMs: Date.now() - start });
      };
      const socket: net.Socket = this.secure
        ? tls.connect({ host: this.host, port: this.port }, onConnect)
        : net.connect({ host: this.host, port: this.port }, onConnect);
      socket.setTimeout(5_000);
      socket.on("timeout", () => {
        socket.destroy();
        resolve({ ok: false, latencyMs: Date.now() - start, error: "Timeout" });
      });
      socket.on("error", (e: Error) => resolve({ ok: false, latencyMs: Date.now() - start, error: e.message }));
    });
  }
}
