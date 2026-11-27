"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { inr } from "../api";
import { Busy, Pill, useLoad, when } from "./Kit";

type Preset = "today" | "yesterday" | "7" | "30" | "90" | "custom";

function startOfDayLocal(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function toDateInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function Dashboard() {
  const [preset, setPreset] = useState<Preset>("30");
  const [customFrom, setCustomFrom] = useState(() => toDateInput(new Date(Date.now() - 30 * 86400_000)));
  const [customTo, setCustomTo] = useState(() => toDateInput(new Date()));

  const { fromIso, toIso } = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDayLocal(now);
    const tomorrowStart = new Date(todayStart.getTime() + 86400_000);
    if (preset === "today") return { fromIso: todayStart.toISOString(), toIso: tomorrowStart.toISOString() };
    if (preset === "yesterday") {
      const yStart = new Date(todayStart.getTime() - 86400_000);
      return { fromIso: yStart.toISOString(), toIso: todayStart.toISOString() };
    }
    if (preset === "custom") {
      const f = customFrom ? new Date(customFrom + "T00:00:00") : new Date(todayStart.getTime() - 30 * 86400_000);
      const t = customTo ? new Date(new Date(customTo + "T00:00:00").getTime() + 86400_000) : tomorrowStart;
      return { fromIso: f.toISOString(), toIso: t.toISOString() };
    }
    const days = Number(preset);
    return {
      fromIso: new Date(todayStart.getTime() - days * 86400_000).toISOString(),
      toIso: tomorrowStart.toISOString(),
    };
  }, [preset, customFrom, customTo]);

  const { data: d, err } = useLoad<any>(
    `/admin/dashboard?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`,
  );

  const maxRev = useMemo(() => {
    if (!d?.dailyTrends?.length) return 1;
    return Math.max(1, ...d.dailyTrends.map((t: any) => t.revenuePaise || 0));
  }, [d]);

  return (
    <div>
      <div className="row between wrapflex" style={{ marginBottom: 14 }}>
        <h1 style={{ marginBottom: 0 }}>Dashboard</h1>
        <div className="chips" role="group" aria-label="Period">
          {(
            [
              ["today", "Today"],
              ["yesterday", "Yesterday"],
              ["7", "Last 7 days"],
              ["30", "Last 30 days"],
              ["90", "Last 90 days"],
              ["custom", "Custom"],
            ] as [Preset, string][]
          ).map(([k, lbl]) => (
            <button key={k} type="button" className={"chip" + (preset === k ? " on" : "")} onClick={() => setPreset(k)}>
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {preset === "custom" && (
        <div className="card row wrapflex" style={{ marginBottom: 16, padding: "12px 16px" }}>
          <div>
            <label htmlFor="dash-from" className="small">From</label>
            <input id="dash-from" type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} style={{ width: 170 }} />
          </div>
          <div>
            <label htmlFor="dash-to" className="small">To</label>
            <input id="dash-to" type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} style={{ width: 170 }} />
          </div>
        </div>
      )}

      {!d ? (
        <Busy err={err} />
      ) : (
        <>
          {(d.awaitingVerification.count > 0 || d.openReconciliation > 0) && (
            <div className="notice warn">
              <strong>Needs attention:</strong> {d.awaitingVerification.count} payment
              {d.awaitingVerification.count === 1 ? "" : "s"} awaiting verification ({inr(d.awaitingVerification.amountPaise)}),{" "}
              {d.openReconciliation} in reconciliation. <Link href="/admin/payments">Open payments &rarr;</Link>
            </div>
          )}

          <div className="kpis">
            <div className="kpi"><b>{inr(d.confirmedRevenuePaise)}</b><span>Confirmed revenue</span></div>
            <div className="kpi"><b>{inr(d.refundsPaise)}</b><span>Refunds recorded</span></div>
            <div className="kpi"><b>{inr(d.netRevenuePaise)}</b><span>Net revenue</span></div>
            <div className="kpi"><b>{d.orders}</b><span>Confirmed orders</span></div>
            <div className="kpi"><b>{inr(d.aovPaise)}</b><span>Average order value</span></div>
            <div className="kpi"><b>{d.returningCustomers} / {d.customers}</b><span>Returning / customers</span></div>
          </div>

          {d.ordersByStatus && (
            <div className="kpis" style={{ marginTop: 12 }}>
              <div className="kpi"><b>{d.ordersByStatus.pending_payment || 0}</b><span>Pending payment</span></div>
              <div className="kpi"><b>{d.ordersByStatus.confirmed || 0}</b><span>Paid / processing</span></div>
              <div className="kpi"><b>{d.ordersByStatus.completed || 0}</b><span>Completed orders</span></div>
              <div className="kpi"><b>{d.ordersByStatus.cancelled || 0}</b><span>Cancelled orders</span></div>
              <div className="kpi"><b>{d.newCustomers || 0}</b><span>New customers</span></div>
              <div className="kpi"><b>{d.catalogStats?.activeProducts || 0}</b><span>Active products ({d.catalogStats?.outOfStock || 0} out of stock)</span></div>
            </div>
          )}

          <p className="small muted" style={{ marginTop: 10 }}>
            Revenue counts only orders whose payment staff verified against a real bank credit. Unpaid, awaiting-verification, disputed and expired orders are excluded.
          </p>

          <section className="card" style={{ marginTop: 16 }}>
            <div className="row between wrapflex">
              <h2 style={{ fontSize: "1.2rem" }}>Sales trends</h2>
              <span className="small muted">{d.dailyTrends?.length || 0} active day(s) in range</span>
            </div>
            {!d.dailyTrends || d.dailyTrends.length === 0 ? (
              <p className="muted small">No confirmed sales in this period.</p>
            ) : (
              <>
                <div className="chart-bars" role="img" aria-label="Daily confirmed revenue bar chart">
                  {d.dailyTrends.map((t: any) => {
                    const pct = Math.max(4, Math.round((t.revenuePaise / maxRev) * 100));
                    return (
                      <div key={t.day} className="chart-bar-col" title={`${t.day}: ${t.orders} orders · ${inr(t.revenuePaise)}`}>
                        <div className="chart-bar" style={{ height: `${pct}%` }} />
                        <span className="chart-bar-lbl">{t.day.slice(5)}</span>
                      </div>
                    );
                  })}
                </div>
                <details style={{ marginTop: 10 }}>
                  <summary className="linkbtn small">View daily breakdown table</summary>
                  <table style={{ marginTop: 8 }}>
                    <thead>
                      <tr><th>Date</th><th>Orders</th><th style={{ textAlign: "right" }}>Revenue</th></tr>
                    </thead>
                    <tbody>
                      {d.dailyTrends.map((t: any) => (
                        <tr key={t.day}>
                          <td>{t.day}</td>
                          <td>{t.orders}</td>
                          <td style={{ textAlign: "right" }}>{inr(t.revenuePaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </>
            )}
          </section>

          <div className="grid g2" style={{ marginTop: 16 }}>
            <section className="card">
              <div className="row between wrapflex">
                <h2 style={{ fontSize: "1.2rem" }}>Top products</h2>
                <Link href="/admin/products" className="small">Products &rarr;</Link>
              </div>
              {d.topProducts.length === 0 ? (
                <p className="muted small">No confirmed sales in this period.</p>
              ) : (
                <table>
                  <thead>
                    <tr><th>Product</th><th>Units</th><th style={{ textAlign: "right" }}>Revenue</th></tr>
                  </thead>
                  <tbody>
                    {d.topProducts.map((t: any) => (
                      <tr key={t.product_id}>
                        <td>{t.name}</td>
                        <td>{t.units}</td>
                        <td style={{ textAlign: "right" }}>{inr(t.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="card">
              <div className="row between wrapflex">
                <h2 style={{ fontSize: "1.2rem" }}>Low stock &amp; inventory alerts</h2>
                <Link href="/admin/inventory" className="small">Inventory &rarr;</Link>
              </div>
              {d.lowStock.length === 0 ? (
                <p className="muted small">All active items are above their thresholds.</p>
              ) : (
                <table>
                  <thead>
                    <tr><th>Item</th><th>Available</th></tr>
                  </thead>
                  <tbody>
                    {d.lowStock.map((l: any) => (
                      <tr key={l.id}>
                        <td>{l.product_name} &mdash; {l.variant_name}</td>
                        <td>
                          <strong>{l.available}</strong> <span className="muted small">/ {l.low_stock_threshold}</span>
                          {l.available <= 0 && <span className="pill bad" style={{ marginLeft: 6 }}>Sold out</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>

          <div className="grid g2" style={{ marginTop: 16 }}>
            <section className="card">
              <div className="row between wrapflex">
                <h2 style={{ fontSize: "1.2rem" }}>Recent orders</h2>
                <Link href="/admin/orders" className="small">All orders &rarr;</Link>
              </div>
              {!d.recentOrders?.length ? (
                <p className="muted small">No orders placed yet.</p>
              ) : (
                <div className="tablewrap">
                  <table>
                    <thead>
                      <tr><th>Order</th><th>Customer</th><th>Payment</th><th style={{ textAlign: "right" }}>Total</th></tr>
                    </thead>
                    <tbody>
                      {d.recentOrders.map((o: any) => (
                        <tr key={o.id}>
                          <td><Link href={`/admin/orders/${o.id}`}><strong>{o.number}</strong></Link></td>
                          <td>{o.customer_name}<div className="small muted">{when(o.created_at)}</div></td>
                          <td><Pill s={o.payment_status} /></td>
                          <td style={{ textAlign: "right" }}>{inr(o.total_paise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="card">
              <div className="row between wrapflex">
                <h2 style={{ fontSize: "1.2rem" }}>Recent admin activity</h2>
                <Link href="/admin/audit" className="small">Audit log &rarr;</Link>
              </div>
              {!d.recentActivity?.length ? (
                <p className="muted small">No administrative actions logged yet.</p>
              ) : (
                <table>
                  <thead>
                    <tr><th>When</th><th>Actor</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {d.recentActivity.map((a: any) => (
                      <tr key={a.id}>
                        <td className="small">{when(a.created_at)}</td>
                        <td className="small">{a.actor_email || "system"}</td>
                        <td><code>{a.action}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>

          <details className="card" style={{ marginTop: 16 }}>
            <summary>How these numbers are defined</summary>
            <dl className="small" style={{ marginTop: 10 }}>
              {Object.entries(d.definitions).map(([k, v]) => (
                <div key={k} style={{ marginBottom: 6 }}>
                  <dt style={{ fontWeight: 600 }}>{k}</dt>
                  <dd style={{ margin: 0 }}>{v as string}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
    </div>
  );
}
