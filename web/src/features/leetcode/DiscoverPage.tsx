"use client";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useHeading } from "@/lib/heading";
import { TAB_TITLES } from "@/lib/sections";
import { useToast } from "@/lib/toast";
import { DifficultyBadge } from "@/components/ui/Badge";
import { Loader, LoadError } from "@/components/ui/Loader";
import { useStartFlow } from "./useStartFlow";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PAGE = 50;
const FILTERS_KEY = "discover-filters";
type Filters = { q: string; category: string; difficulty: string; show: string; premium: string; sort: string; minRatio: string; minVotes: string };
const BLANK: Filters = { q: "", category: "", difficulty: "", show: "fresh", premium: "any", sort: "score", minRatio: "", minVotes: "" };

const Select = ({ value, onChange, label, children }: { value: string; onChange: (v: string) => void; label: string; children: React.ReactNode }) =>
  <div className="control"><div className="select is-fullwidth"><select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{children}</select></div></div>;

const ago = (ts?: number) => {
  if (!ts) return "";
  const days = Math.floor((Date.now() / 1000 - ts) / 86400);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};

// Where a problem stands for you, in a word or two. Empty for one you have never seen.
const standing = (r: Any) => r.pool === "core" ? "in core" : r.pool === "explored" ? "explored"
  : r.leetcode === "solved" ? "solved on LeetCode" : r.leetcode === "tried" ? "tried on LeetCode" : r.saved ? "saved" : "";

function IndexStatus({ info, refresh }: { info: Any; refresh: () => void }) {
  const p = info.progress || {};
  const meta = info.meta;
  if (p.running) {
    const what = p.phase === "votes" ? "Fetching likes and dislikes" : "Listing problems";
    return <p className="help discover-index" role="status"><span className="spinner spinner-sm" /> {what}: {p.done.toLocaleString()} of {(p.total || 0).toLocaleString()}. Takes about two minutes.</p>;
  }
  return (
    <p className="help discover-index">
      {meta ? <>{meta.count.toLocaleString()} LeetCode algorithm problems indexed {ago(meta.fetched_at)}, {meta.premium?.toLocaleString() ?? 0} of them Premium.{" "}</>
        : <>No problem index yet.{" "}</>}
      {!info.status_known && (info.signed_in ? "Refresh to mark the ones you have already done on LeetCode. "
        : "Save your LeetCode cookie in Settings to leave out the ones you have already done there. ")}
      {p.error && <span className="is-danger">{p.error} </span>}
      <button type="button" className="button is-small is-ghost" onClick={refresh}>{meta ? "Refresh" : "Build it"}</button>
    </p>
  );
}

export function DiscoverPage() {
  useHeading(...TAB_TITLES.discover);
  const qc = useQueryClient();
  const toast = useToast();
  const start = useStartFlow();
  const packs = useQuery({ queryKey: ["api", "/packs"], queryFn: () => api("/packs") });
  const [importing, setImporting] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [f, setF] = useState<Filters>(BLANK);
  const [debounced, setDebounced] = useState<Filters>(BLANK);
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState<string | null>(null);
  const [focus, setFocus] = useState("");

  // Filters are remembered per browser; the page still works without storage.
  useEffect(() => {
    try { const saved = JSON.parse(window.localStorage.getItem(FILTERS_KEY) || "null"); if (saved) { setF({ ...BLANK, ...saved }); setDebounced({ ...BLANK, ...saved }); } } catch { /* fine */ }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => { setDebounced(f); setLimit(PAGE); try { window.localStorage.setItem(FILTERS_KEY, JSON.stringify({ ...f, q: "" })); } catch { /* fine */ } }, 200);
    return () => clearTimeout(t);
  }, [f]);
  const set = (k: keyof Filters) => (v: string) => setF((x) => ({ ...x, [k]: v }));

  const info = useQuery({
    queryKey: ["api", "/catalog"], queryFn: () => api("/catalog"),
    refetchInterval: (q) => (q.state.data as Any)?.progress?.running ? 2000 : false,
  });
  const running = !!info.data?.progress?.running;
  const minRatio = debounced.minRatio !== "" ? Number(debounced.minRatio) / 100 : info.data?.min_ratio ?? 0.85;
  const minVotes = debounced.minVotes !== "" ? Number(debounced.minVotes) : info.data?.min_votes ?? 500;
  const params = new URLSearchParams({ q: debounced.q, category: debounced.category, difficulty: debounced.difficulty, show: debounced.show,
    premium: debounced.premium, sort: debounced.sort, min_ratio: String(minRatio), min_votes: String(minVotes), limit: String(limit) });
  const results = useQuery({
    queryKey: ["api", "/catalog/search", params.toString(), info.data?.meta?.fetched_at],
    queryFn: () => api(`/catalog/search?${params}`), enabled: !!info.data?.meta, placeholderData: keepPreviousData,
  });

  if (packs.isLoading || info.isLoading) return <Loader message="Loading Discover…" />;

  const refresh = async () => { try { await api("/catalog/refresh", "POST"); } catch (e) { toast((e as Error).message); } info.refetch(); };
  const importPack = async (name: string) => {
    setImporting(name);
    setStatus(`Importing ${name} (fetching metadata, be patient)…`);
    try {
      const r = await api("/import/pack", "POST", { pack: name, fetch_metadata: true });
      setStatus(`Imported ${r.total} (${r.metadata_fetched} enriched, ${r.metadata_failed} failed).`);
      qc.invalidateQueries();
    } catch (e) { setStatus((e as Error).message); } finally { setImporting(null); }
  };
  // Starting a problem outside the library solves it as explored; the core library is untouched.
  const begin = async (r: Any) => {
    setBusy(r.slug);
    try {
      const p = r.pool === "core" ? r : await api("/problem/explore", "POST", { slug: r.slug });
      start(r.slug, "adhoc", "", p.title || r.title, p.category || r.category || "");
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const somethingNew = async () => {
    setBusy("new");
    try {
      const res = await api(`/catalog/pick?category=${encodeURIComponent(focus)}&premium=${debounced.premium}`);
      if (!res.problem) { toast("Nothing new clears the quality bar there. Try another topic or lower the bar."); return; }
      toast(`${res.problem.title}: ${Math.round(res.problem.like_ratio * 100)}% liked, ${res.problem.category}.`);
      await begin(res.problem);
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const toggleSave = async (r: Any) => {
    setBusy(r.slug);
    try { await api(`/problem/${encodeURIComponent(r.slug)}/save`, "POST", { saved: !r.saved }); qc.invalidateQueries(); }
    catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const addToCore = async (r: Any) => {
    setBusy(r.slug);
    try { await api("/import/problem", "POST", { slug: r.slug }); toast(`${r.title} is in your core library now.`); qc.invalidateQueries(); }
    catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };

  const categories: string[] = info.data?.categories || [];
  const data = results.data as Any;
  const rows: Any[] = data?.rows || [];
  return (
    <>
      <div className="section-title">Explore new problems</div>
      <p className="help">Every LeetCode algorithm problem, searchable here. Problems you start from this page are explored: they count toward your topics under All, and stay out of your core library and reviews unless you add them.</p>
      {info.error ? <LoadError error={info.error} retry={() => info.refetch()} /> : <IndexStatus info={info.data} refresh={refresh} />}

      <div className="box discover-new">
        <div>
          <b>Try something new</b>
          <div className="small">The best-liked Medium you have never seen, in your weakest topic unless you pick one.</div>
        </div>
        <Select value={focus} onChange={setFocus} label="Topic for something new"><option value="">Weakest topic</option>{categories.map((c) => <option key={c}>{c}</option>)}</Select>
        <button type="button" className="button is-primary" disabled={!info.data?.meta || busy === "new"} onClick={somethingNew}>{busy === "new" ? "Finding…" : "Start one"}</button>
      </div>

      <div className="discover-filters">
        <div className="control discover-search"><input className="input" aria-label="Search problems" placeholder="Search title, slug or #" value={f.q} onChange={(e) => set("q")(e.target.value)} /></div>
        <Select value={f.category} onChange={set("category")} label="Topic"><option value="">Any topic</option>{categories.map((c) => <option key={c}>{c}</option>)}</Select>
        <Select value={f.difficulty} onChange={set("difficulty")} label="Difficulty"><option value="">Any difficulty</option><option>Easy</option><option>Medium</option><option>Hard</option></Select>
        <Select value={f.show} onChange={set("show")} label="Which problems">
          <option value="fresh">Never seen</option><option value="saved">Saved for later</option><option value="explored">Explored</option><option value="all">Everything</option></Select>
        <Select value={f.premium} onChange={set("premium")} label="Premium">
          <option value="any">Include Premium</option><option value="hide">Hide Premium</option><option value="only">Premium only</option></Select>
        <Select value={f.sort} onChange={set("sort")} label="Sort">
          <option value="score">Best liked (by confidence)</option><option value="ratio">Like ratio</option><option value="votes">Most votes</option>
          <option value="acceptance">Acceptance rate</option><option value="number">Number</option></Select>
        <label className="discover-bar small">Liked ≥ <input className="input is-small" type="number" min={0} max={100} step={1} inputMode="numeric" aria-label="Minimum like ratio, percent"
          placeholder={String(Math.round((info.data?.min_ratio ?? 0.85) * 100))} value={f.minRatio} onChange={(e) => set("minRatio")(e.target.value)} />%</label>
        <label className="discover-bar small">Votes ≥ <input className="input is-small" type="number" min={0} step={100} inputMode="numeric" aria-label="Minimum votes"
          placeholder={String(info.data?.min_votes ?? 500)} value={f.minVotes} onChange={(e) => set("minVotes")(e.target.value)} /></label>
      </div>

      <div id="discover-results">
        {!info.data?.meta ? <p className="empty">{running ? "Building the index. Results appear here when it finishes." : "Build the index to search every LeetCode algorithm problem."}</p>
          : results.isLoading ? <Loader message="Searching…" />
          : results.error ? <LoadError error={results.error} retry={() => results.refetch()} />
          : !rows.length ? <p className="empty">{f.q ? "No problem matches that search." : "Nothing clears the quality bar with these filters. Lower the bar or widen the filters."}</p>
          : <>
            <p className="small discover-count">{data.total.toLocaleString()} {data.total === 1 ? "problem" : "problems"}{f.q ? "" : ` liked at least ${Math.round(minRatio * 100)}% with ${minVotes.toLocaleString()}+ votes`}</p>
            <table className="table is-app is-fullwidth is-hoverable problems-table discover-table">
              <thead><tr><th>#</th><th>Problem</th><th>Diff</th><th>Liked</th><th>Votes</th><th>AC</th><th /></tr></thead>
              <tbody>{rows.map((r) => {
                const where = standing(r);
                return (
                  <tr key={r.slug}>
                    <td className="small problem-number" data-label="#">{r.id ?? "-"}</td>
                    <td data-label="Problem"><div><a href={`https://leetcode.com/problems/${r.slug}/`} target="_blank" rel="noopener">{r.title}</a>
                      {r.paid && <span className="tag is-warning is-light pool-tag" title="Needs LeetCode Premium">Premium</span>}
                      {where && <span className="tag is-light pool-tag">{where}</span>}
                      <div className="small">{r.category || "Unclassified"}</div></div></td>
                    <td data-label="Diff"><DifficultyBadge difficulty={r.difficulty} /></td>
                    <td data-label="Liked">{r.like_ratio != null ? <b>{Math.round(r.like_ratio * 100)}%</b> : <span className="small">-</span>}</td>
                    <td className="small" data-label="Votes">{r.votes ? r.votes.toLocaleString() : "-"}</td>
                    <td className="small" data-label="AC">{r.ac_rate != null ? `${r.ac_rate}%` : "-"}</td>
                    <td className="problem-action"><div className="problem-actions">
                      <button className="button is-small start" disabled={busy === r.slug} onClick={() => begin(r)}>Start</button>
                      {r.pool !== "core" && r.pool !== "explored" && <button className="button is-small is-ghost" disabled={busy === r.slug} aria-pressed={!!r.saved} onClick={() => toggleSave(r)}>{r.saved ? "Saved" : "Save"}</button>}
                      {r.pool !== "core" && <button className="button is-small is-link is-light" disabled={busy === r.slug} title="Add to your core library, so it comes back for review" onClick={() => addToCore(r)}>Add to core</button>}
                    </div></td>
                  </tr>
                );
              })}</tbody>
            </table>
            {rows.length < data.total && <button type="button" className="button is-small" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, data.total - rows.length)} more</button>}
          </>}
      </div>

      <div className="section-title">Curated packs</div>
      <p className="help">A pack adds its problems to your core library: they are scheduled, reviewed and counted in your topics.</p>
      <div className="pack-grid">{(packs.data as Any[] | undefined)?.map((p) => (
        <div className="box pack-card" key={p.name}>
          <div><b>{p.label}</b><div className="small">{p.imported}/{p.total} imported</div>
            <div className="goal-track"><span className="goal-fill" style={{ width: `${Math.round((p.imported / p.total) * 100)}%` }} /></div></div>
          <button className="button is-primary is-small" disabled={importing === p.name} onClick={() => importPack(p.name)}>{p.imported >= p.total ? "Refresh" : "Import"}</button>
        </div>))}</div>
      <div className="help" id="import-status">{status}</div>
    </>
  );
}
