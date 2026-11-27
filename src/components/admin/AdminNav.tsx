"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { post } from "../api";

export default function AdminNav({
  links,
  userEmail,
  userRole,
}: {
  links: { href: string; label: string }[];
  userEmail?: string;
  userRole?: string;
}) {
  const p = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="admin-brand-row">
        <div style={{ fontFamily: "var(--serif)", fontSize: "1.2rem", color: "#fff" }}>Maison Beauty</div>
        <button
          type="button"
          className="admin-menu-btn"
          aria-expanded={open}
          aria-controls="admin-nav-drawer"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Menu"}
        </button>
      </div>
      <div id="admin-nav-drawer" className={"admin-nav-wrap" + (open ? " open" : "")}>
        <nav aria-label="Admin" onClick={() => setOpen(false)}>
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={(l.href === "/admin" ? p === "/admin" : p.startsWith(l.href)) ? "page" : undefined}
            >
              {l.label}
            </Link>
          ))}
          <div style={{ borderTop: "1px solid rgba(255,255,255,.12)", margin: "10px 0", paddingTop: 10 }}>
            <a href="/" target="_blank" rel="noopener noreferrer">
              View storefront ↗
            </a>
            <a
              href="#"
              onClick={async (e) => {
                e.preventDefault();
                await post("/admin/auth/logout");
                window.location.reload();
              }}
            >
              Sign out
            </a>
          </div>
        </nav>
        {userEmail && (
          <div className="small" style={{ padding: "12px 10px 4px", opacity: 0.82 }}>
            <div>{userEmail}</div>
            <div style={{ textTransform: "capitalize", fontSize: "0.78rem", opacity: 0.85 }}>
              {userRole?.replace(/_/g, " ")}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
