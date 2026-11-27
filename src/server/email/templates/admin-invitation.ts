export function renderAdminInvitationEmail(opts: { email: string; code: string; role: string; origin: string; expiresInDays?: number }): { subject: string; html: string; text: string } {
  const expiry = opts.expiresInDays || 7;
  const registerUrl = `${opts.origin}/admin/register?code=${encodeURIComponent(opts.code)}&email=${encodeURIComponent(opts.email)}`;
  const subject = "You've been invited to join Maison Beauty Administration";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f6f1ee; margin: 0; padding: 24px; color: #1f1d1b; }
    .container { max-width: 520px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e5dfd8; overflow: hidden; }
    .header { background: #26211e; color: #fbf9f7; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 22px; font-weight: 500; letter-spacing: 2px; text-transform: uppercase; }
    .content { padding: 32px 28px; line-height: 1.6; }
    .code-box { background: #fbf9f7; border: 1px solid #d5ccc3; border-radius: 6px; padding: 16px; text-align: center; margin: 20px 0; }
    .code { font-size: 20px; font-weight: 700; letter-spacing: 2px; color: #1f1d1b; font-family: monospace; }
    .btn { display: inline-block; background: #26211e; color: #ffffff !important; text-decoration: none; padding: 14px 28px; border-radius: 4px; font-weight: 600; margin: 18px 0; text-align: center; }
    .footer { background: #f8f6f4; border-top: 1px solid #eee8e2; padding: 18px 24px; text-align: center; font-size: 12px; color: #8c827a; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1>Maison Beauty</h1></div>
    <div class="content">
      <p>Hello,</p>
      <p>You have been invited to join the Maison Beauty administrative team as <strong>${opts.role}</strong>.</p>
      <p>Use the single-use registration code below to create your account:</p>
      
      <div class="code-box">
        <div class="code">${opts.code}</div>
        <div style="font-size: 12px; color: #706861; margin-top: 6px;">Expires in ${expiry} days &bull; Single-use only</div>
      </div>

      <div style="text-align: center;">
        <a href="${registerUrl}" class="btn">Register Admin Account</a>
      </div>

      <p style="font-size: 13px; color: #706861;">During registration, an email OTP verification will be required to activate your administrator privileges.</p>
    </div>
    <div class="footer">&copy; ${new Date().getFullYear()} Maison Beauty &bull; Confidential</div>
  </div>
</body>
</html>`;

  const text = `Maison Beauty - Administrator Invitation\n\nYou have been invited to join as ${opts.role}.\nYour single-use registration code: ${opts.code}\n\nRegister here: ${registerUrl}`;

  return { subject, html, text };
}
