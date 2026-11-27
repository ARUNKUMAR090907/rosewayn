"use client";

import { useState, useEffect } from "react";
import { post } from "../api";

export default function AdminRegister() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState("");

  const [step, setStep] = useState<"fill" | "otp" | "success">("fill");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [countdown, setCountdown] = useState(0);

  // Pre-fill from query parameters if present
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const urlCode = params.get("code");
      const urlEmail = params.get("email");
      if (urlCode) setCode(urlCode.trim().toUpperCase());
      if (urlEmail) setEmail(urlEmail.trim().toLowerCase());
    }
  }, []);

  useEffect(() => {
    if (countdown > 0) {
      const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [countdown]);

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);

    try {
      if (!name.trim()) throw new Error("Enter your full name.");
      if (!email.trim() || !email.includes("@")) throw new Error("Enter a valid administrative email.");
      if (password.length < 12) throw new Error("Password must be at least 12 characters long.");
      if (!code.trim()) throw new Error("Administrator registration invitation code is required.");

      await post("/admin/auth/register/send-otp", {
        code: code.trim().toUpperCase(),
        email: email.trim().toLowerCase(),
        name: name.trim(),
      });

      setStep("otp");
      setCountdown(60);
    } catch (e: any) {
      setErr(e.message || "Failed to validate registration code.");
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);

    try {
      if (!otp.trim() || otp.trim().length < 6) {
        throw new Error("Enter the 6-digit verification code sent to your email.");
      }

      await post("/admin/auth/register/complete", {
        code: code.trim().toUpperCase(),
        email: email.trim().toLowerCase(),
        name: name.trim(),
        password,
        otp: otp.trim(),
      });

      setStep("success");
    } catch (e: any) {
      setErr(e.message || "Registration failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 16, background: "#f6f1ee" }}>
      <div className="card" style={{ width: "100%", maxWidth: 480, background: "#ffffff", padding: 32, borderRadius: 8, boxShadow: "0 4px 20px rgba(0,0,0,0.06)" }}>
        <div style={{ textAlign: "center", marginBottom: 24 }}>
          <h1 style={{ fontSize: "1.7rem", margin: "0 0 8px 0", color: "#26211e", letterSpacing: "1px", textTransform: "uppercase" }}>Maison Beauty</h1>
          <p style={{ margin: 0, color: "#706861", fontSize: "0.9rem" }}>Restricted Administrator Registration</p>
        </div>

        {err && (
          <div className="notice error" role="alert" style={{ background: "#fef2f2", color: "#991b1b", border: "1px solid #fecaca", padding: "10px 14px", borderRadius: 4, marginBottom: 16, fontSize: "0.85rem" }}>
            {err}
          </div>
        )}

        {step === "fill" && (
          <form onSubmit={handleRequestOtp}>
            <div style={{ marginBottom: 14 }}>
              <label htmlFor="reg-name" style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 4, color: "#374151" }}>Admin Name</label>
              <input
                id="reg-name"
                type="text"
                autoComplete="name"
                placeholder="Full Legal Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 4, fontSize: "0.95rem" }}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <label htmlFor="reg-email" style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 4, color: "#374151" }}>Admin Email ID</label>
              <input
                id="reg-email"
                type="email"
                autoComplete="email"
                placeholder="admin@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 4, fontSize: "0.95rem" }}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <label htmlFor="reg-password" style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 4, color: "#374151" }}>Password (12+ characters)</label>
              <input
                id="reg-password"
                type="password"
                autoComplete="new-password"
                placeholder="At least 12 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 4, fontSize: "0.95rem" }}
              />
            </div>

            <div style={{ marginBottom: 20 }}>
              <label htmlFor="reg-code" style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 4, color: "#374151" }}>Admin Registration Code</label>
              <input
                id="reg-code"
                type="text"
                autoComplete="off"
                placeholder="MB-XXXX-XXXX-XXXX"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                required
                style={{ width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 4, fontSize: "1rem", letterSpacing: "1px", fontFamily: "monospace" }}
              />
              <p style={{ fontSize: "0.75rem", color: "#6b7280", margin: "4px 0 0 0" }}>Requires an active single-use invitation code generated via server CLI.</p>
            </div>

            <button
              type="submit"
              className="btn"
              disabled={busy}
              style={{ width: "100%", padding: "12px", background: "#26211e", color: "#ffffff", border: "none", borderRadius: 4, fontWeight: 600, cursor: busy ? "not-allowed" : "pointer" }}
            >
              {busy ? "Validating & Sending OTP…" : "Request Verification Code"}
            </button>
          </form>
        )}

        {step === "otp" && (
          <form onSubmit={handleCompleteRegistration}>
            <div style={{ background: "#f8f6f4", border: "1px solid #e5dfd8", padding: 14, borderRadius: 6, marginBottom: 18, fontSize: "0.85rem", color: "#4b5563" }}>
              A 6-digit verification code has been dispatched to <strong>{email}</strong>. Please check your inbox and spam folder.
            </div>

            <div style={{ marginBottom: 20 }}>
              <label htmlFor="reg-otp" style={{ display: "block", fontSize: "0.85rem", fontWeight: 600, marginBottom: 6, color: "#374151" }}>6-Digit Verification Code</label>
              <input
                id="reg-otp"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                autoFocus
                placeholder="123456"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                required
                style={{ width: "100%", padding: "12px", border: "2px solid #26211e", borderRadius: 4, fontSize: "1.4rem", textAlign: "center", letterSpacing: "6px", fontFamily: "monospace" }}
              />
            </div>

            <button
              type="submit"
              className="btn"
              disabled={busy || otp.length < 6}
              style={{ width: "100%", padding: "12px", background: "#26211e", color: "#ffffff", border: "none", borderRadius: 4, fontWeight: 600, cursor: busy ? "not-allowed" : "pointer", marginBottom: 12 }}
            >
              {busy ? "Registering Administrator…" : "Verify & Complete Registration"}
            </button>

            <div style={{ textAlign: "center", fontSize: "0.85rem" }}>
              {countdown > 0 ? (
                <span style={{ color: "#6b7280" }}>Resend code in {countdown}s</span>
              ) : (
                <button
                  type="button"
                  onClick={handleRequestOtp}
                  disabled={busy}
                  style={{ background: "none", border: "none", color: "#7c2d12", textDecoration: "underline", cursor: "pointer", padding: 0 }}
                >
                  Resend verification code
                </button>
              )}
            </div>
          </form>
        )}

        {step === "success" && (
          <div style={{ textAlign: "center", padding: "12px 0" }}>
            <div style={{ width: 48, height: 48, borderRadius: "50%", background: "#ecfdf5", color: "#059669", fontSize: 24, display: "grid", placeItems: "center", margin: "0 auto 16px auto" }}>
              ✓
            </div>
            <h2 style={{ fontSize: "1.3rem", margin: "0 0 8px 0", color: "#065f46" }}>Registration Complete!</h2>
            <p style={{ color: "#4b5563", fontSize: "0.9rem", margin: "0 0 20px 0" }}>
              Your administrator account for <strong>{email}</strong> has been successfully verified and activated.
            </p>
            <a
              href="/admin"
              className="btn"
              style={{ display: "inline-block", padding: "12px 24px", background: "#26211e", color: "#ffffff", textDecoration: "none", borderRadius: 4, fontWeight: 600 }}
            >
              Go to Admin Login
            </a>
          </div>
        )}

        <div style={{ marginTop: 24, textAlign: "center", borderTop: "1px solid #f3f4f6", paddingTop: 16 }}>
          <a href="/admin" style={{ fontSize: "0.8rem", color: "#6b7280", textDecoration: "none" }}>&larr; Back to Admin Sign In</a>
        </div>
      </div>
    </div>
  );
}
