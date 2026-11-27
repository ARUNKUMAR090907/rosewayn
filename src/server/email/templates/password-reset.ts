export function renderPasswordResetEmail(opts: { email: string; otp: string; expiresInMinutes?: number }): { subject: string; html: string; text: string } {
  const expiry = opts.expiresInMinutes || 10;
  const subject = `Maison Beauty Password Reset Code: ${opts.otp}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f6f1ee; margin: 0; padding: 24px; }
    .container { max-width: 500px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e5dfd8; padding: 32px; }
    .otp-box { background: #fbf9f7; border: 2px dashed #d5ccc3; border-radius: 6px; padding: 18px; text-align: center; margin: 20px 0; }
    .otp-code { font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #7c2d12; font-family: monospace; }
  </style>
</head>
<body>
  <div class="container">
    <h2 style="margin-top:0; color:#26211e;">Password Reset Request</h2>
    <p>We received a request to reset your Maison Beauty password. Enter the code below to proceed:</p>
    <div class="otp-box">
      <div class="otp-code">${opts.otp}</div>
      <p style="font-size: 12px; color: #706861; margin: 6px 0 0 0;">Expires in ${expiry} minutes</p>
    </div>
    <p style="font-size: 13px; color: #706861;">If you didn't request a password reset, you can safely ignore this email.</p>
  </div>
</body>
</html>`;

  const text = `Your Maison Beauty password reset code is: ${opts.otp} (valid for ${expiry} minutes).`;
  return { subject, html, text };
}
