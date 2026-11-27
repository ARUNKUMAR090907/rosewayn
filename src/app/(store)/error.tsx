"use client";
export default function Error({ reset }: { error: Error; reset: () => void }) {
  return <div className="wrap empty" role="alert"><h1>Something went wrong</h1><p className="muted">This page couldn’t load. Your cart is safe.</p><button className="btn" onClick={reset}>Try again</button></div>;
}
