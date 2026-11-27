"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { IconBag, IconHeart, IconMenu, IconSearch, IconUser } from "./Icons";

export default function Header({ brand, nav, signedIn }: { brand: string; nav: { label: string; href: string }[]; signedIn: boolean }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => fetch("/api/cart/count", { credentials: "same-origin" }).then((r) => r.json()).then((d) => live && setCount(d.count ?? 0)).catch(() => {});
    load();
    window.addEventListener("cart:changed", load);
    return () => { live = false; window.removeEventListener("cart:changed", load); };
  }, []);
  return (
    <header className="header">
      <div className="wrap">
        <div className="row">
          <button className="iconbtn menu-toggle" aria-label="Menu" aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen(!open)}><IconMenu /></button>
          <Link href="/" className="logo">{brand}</Link>
          <nav className="nav" aria-label="Main">{nav.map((n) => <Link key={n.href + n.label} href={n.href}>{n.label}</Link>)}</nav>
          <div className="spacer" />
          <form className="searchform" action="/shop" role="search"><label className="sr-only" htmlFor="hs">Search products</label><input id="hs" name="q" type="search" placeholder="Search name, ingredient, shade…" /></form>
          <Link className="iconbtn" href="/shop?focus=search" aria-label="Search" style={{ display: "inline-flex" }}><span className="menu-toggle" style={{ display: "contents" }}><IconSearch /></span></Link>
          <Link className="iconbtn" href={signedIn ? "/account" : "/login"} aria-label={signedIn ? "Account" : "Sign in"}><IconUser /></Link>
          <Link className="iconbtn" href="/wishlist" aria-label="Wishlist"><IconHeart /></Link>
          <Link className="iconbtn" href="/cart" aria-label={`Cart, ${count} item${count === 1 ? "" : "s"}`}><IconBag />{count > 0 && <span className="badge">{count}</span>}</Link>
        </div>
        <div id="mobile-nav" className={"mobile-nav" + (open ? " open" : "")}>
          <form action="/shop" role="search" style={{ marginBottom: 8 }}><label className="sr-only" htmlFor="ms">Search products</label><input id="ms" name="q" type="search" placeholder="Search…" /></form>
          {nav.map((n) => <Link key={n.href + n.label} href={n.href} onClick={() => setOpen(false)}>{n.label}</Link>)}
        </div>
      </div>
    </header>
  );
}
