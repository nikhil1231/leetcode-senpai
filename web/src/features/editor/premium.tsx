"use client";
// The local Premium judge (server/premium): a Premium problem's tests are written here the first time it is opened,
// and Run and Submit use them instead of LeetCode. This follows their status while they are written.
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export type LocalJudge = { status: "generating" | "ready" | "failed" | "unsupported" | "no_model" | "missing"; error?: string | null; reason?: string | null; counts?: Record<string, number> | null };

const POLL_MS = 4000;

// The status, polled while the tests are being written; `onReady` runs once when they land.
export function useLocalJudge(slug: string, initial: LocalJudge | null | undefined, onReady: () => void) {
  const [st, setSt] = useState<LocalJudge | null>(initial ?? null);
  useEffect(() => { if (initial) setSt(initial); }, [initial]);
  useEffect(() => {
    if (!st || st.status !== "generating") return;
    let stop = false;
    const t = setInterval(() => {
      api(`/premium/${encodeURIComponent(slug)}/status`).then((next: LocalJudge) => {
        if (stop) return;
        setSt(next);
        if (next.status === "ready") onReady();
      }).catch(() => {});
    }, POLL_MS);
    return () => { stop = true; clearInterval(t); };
  }, [st, slug, onReady]);
  const rewrite = async () => { setSt((cur) => ({ ...cur, status: "generating" })); try { await api(`/premium/${encodeURIComponent(slug)}/regenerate`, "POST"); } catch (e) { setSt({ status: "failed", error: (e as Error).message }); } };
  return { st, rewrite };
}

export function LocalJudgeNote({ st, url, onRewrite }: { st: LocalJudge; url?: string; onRewrite: () => void }) {
  const lc = url ? <a className="editor-lc-link" href={url} target="_blank" rel="noopener">open it on LeetCode ↗</a> : "open it on LeetCode";
  if (st.status === "generating" && st.counts) return <p className="small editor-custom-note" id="premium-note">New tests for this Premium problem are being written. Run and Submit use the current ones until they&apos;re ready.</p>;
  if (st.status === "generating") return <p className="small editor-custom-note" id="premium-note">This is a Premium problem, so it&apos;s judged here instead of on LeetCode. The tests are being written now, usually in a minute or two; you can start coding meanwhile.</p>;
  if (st.status === "ready") {
    const c = st.counts || {};
    return <p className="small editor-custom-note" id="premium-note">Premium problem, judged here in Python. Run checks your input against a reference solution; Submit runs the examples and {(c.small || 0) + (c.large || 0)} hidden cases, {c.large || 0} of them large. Tests look wrong? <button className="console-tool" type="button" onClick={onRewrite}>Rewrite tests</button></p>;
  }
  if (st.status === "unsupported") return <p className="small editor-custom-note" id="premium-note">This Premium problem can&apos;t be judged here ({st.reason || "it needs LeetCode's judge"}). To judge it, {lc}.</p>;
  if (st.status === "no_model") return <p className="small editor-custom-note" id="premium-note">Judging a Premium problem here needs a model to write its tests, and none is configured.</p>;
  return <p className="small editor-custom-note" id="premium-note">Writing this Premium problem&apos;s tests didn&apos;t work{st.error ? ` (${st.error.slice(0, 200)})` : ""}. <button className="console-tool" type="button" onClick={onRewrite}>Try again</button></p>;
}
