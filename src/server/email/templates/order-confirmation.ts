import { paiseToDecimal } from "@/lib/money";

export function renderOrderConfirmationEmail(opts: {
  orderNumber: string;
  customerName: string;
  totalPaise: number;
  items: { name: string; qty: number; lineTotalPaise: number }[];
  origin: string;
}): { subject: string; html: string; text: string } {
  const subject = `Your Maison Beauty Order Confirmed: ${opts.orderNumber}`;
  const total = paiseToDecimal(opts.totalPaise);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f6f1ee; margin: 0; padding: 24px; color: #1f1d1b; }
    .container { max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e5dfd8; padding: 32px; }
    .header { text-align: center; border-bottom: 1px solid #eee8e2; padding-bottom: 20px; }
    .items { width: 100%; border-collapse: collapse; margin: 20px 0; }
    .items td, .items th { padding: 10px; border-bottom: 1px solid #eee8e2; text-align: left; }
    .total-row { font-weight: 700; font-size: 16px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 style="margin:0; font-size: 22px; text-transform: uppercase; letter-spacing: 2px;">Maison Beauty</h1>
      <p style="color:#706861; margin: 8px 0 0 0;">Payment Verified &bull; Order ${opts.orderNumber}</p>
    </div>
    <p>Dear ${opts.customerName},</p>
    <p>Thank you for shopping with Maison Beauty! Your UPI payment has been verified, and your order is now being processed.</p>
    
    <table class="items">
      <thead>
        <tr><th>Product</th><th>Qty</th><th style="text-align:right;">Total</th></tr>
      </thead>
      <tbody>
        ${opts.items.map((it) => `<tr><td>${it.name}</td><td>${it.qty}</td><td style="text-align:right;">₹${paiseToDecimal(it.lineTotalPaise)}</td></tr>`).join("")}
        <tr class="total-row"><td colspan="2">Total Paid</td><td style="text-align:right;">₹${total}</td></tr>
      </tbody>
    </table>

    <p style="text-align:center; margin-top: 24px;">
      <a href="${opts.origin}/track" style="background:#26211e; color:#fff; padding:12px 24px; text-decoration:none; border-radius:4px; font-weight:600;">Track Your Order</a>
    </p>
  </div>
</body>
</html>`;

  const text = `Maison Beauty Order ${opts.orderNumber}\n\nDear ${opts.customerName},\nYour payment of ₹${total} has been verified and your order is being processed.`;
  return { subject, html, text };
}
