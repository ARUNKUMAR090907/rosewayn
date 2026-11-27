export function renderAdminVerificationEmail(opts: { adminName?: string; otp: string; expiresInMinutes?: number }): { subject: string; html: string; text: string } {
  const expiry = opts.expiresInMinutes || 10;
  const name = opts.adminName ? opts.adminName.trim() : "Administrator";
  const subject = `Your Maison Beauty Admin Verification Code: ${opts.otp}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f6f1ee; margin: 0; padding: 24px; color: #1f1d1b; }
    .container { max-width: 520px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e5dfd8; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); }
    .header { background: #26211e; color: #fbf9f7; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 22px; font-weight: 500; letter-spacing: 2px; text-transform: uppercase; }
    .content { padding: 32px 28px; line-height: 1.6; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 12px; }
    .otp-box { background: #fbf9f7; border: 2px dashed #d5ccc3; border-radius: 6px; padding: 20px; text-align: center; margin: 24px 0; }
    .otp-code { font-size: 36px; font-weight: 700; letter-spacing: 8px; color: #7c2d12; font-family: monospace; }
    .expiry { font-size: 13px; color: #706861; margin-top: 8px; }
    .security-notice { background: #fff8f5; border-left: 4px solid #c2410c; padding: 12px 16px; margin: 20px 0; font-size: 13px; color: #9a3412; }
    .footer { background: #f8f6f4; border-top: 1px solid #eee8e2; padding: 18px 24px; text-align: center; font-size: 12px; color: #8c827a; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>Maison Beauty</h1>
    </div>
    <div class="content">
      <div class="greeting">Hello ${name},</div>
      <p>A request was submitted to complete your Maison Beauty administrator registration. Enter the verification code below to confirm your account.</p>
      
      <div class="otp-box">
        <div class="otp-code">${opts.otp}</div>
        <div class="expiry">Valid for ${expiry} minutes</div>
      </div>

      <div class="security-notice">
        <strong>Security Notice:</strong> Never share this verification code or your registration code with anyone. Maison Beauty staff will never ask for your code.
      </div>

      <p style="font-size: 13px; color: #706861;">If you did not initiate this registration, please disregard this email or notify your system administrator immediately.</p>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} Maison Beauty &bull; High-Performance Cosmetics &bull; Confidential
    </div>
  </div>
</body>
</html>`;

  const text = `Maison Beauty - Admin Verification\n\nHello ${name},\n\nYour administrator verification code is: ${opts.otp}\n\nThis code expires in ${expiry} minutes.\n\nNever share this code with anyone. If you did not request this, please disregard this email.`;

  return { subject, html, text };
}
