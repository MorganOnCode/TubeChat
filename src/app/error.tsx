"use client";

/** Shown when a page fails to render, most often because the database is unreachable. */
export default function ErrorPage() {
  return (
    <div className="wrap" style={{ paddingTop: 96, paddingBottom: 96, textAlign: "center" }}>
      <h1 className="section-title">Something went wrong</h1>
      <p style={{ marginTop: 10, color: "var(--ink-3)" }}>
        We couldn’t load this page. It’s usually temporary.
      </p>
      <button className="btn accent" style={{ marginTop: 20 }} onClick={() => window.location.reload()} type="button">
        Try again
      </button>
    </div>
  );
}
