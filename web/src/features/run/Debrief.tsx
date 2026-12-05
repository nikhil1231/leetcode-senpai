"use client";

// The tutor's debrief of a solve (server/debrief.py): a few paragraphs on how it went, the habit to try next, and what
// keeps coming up across recent solves. Older solves without one show the process review they were given instead.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export function DebriefBody({ debrief, review }: { debrief?: Any; review?: Any }) {
  if (debrief?.debrief) {
    const paragraphs = String(debrief.debrief).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const well: string[] = debrief.went_well || [];
    return (
      <div className="debrief">
        {paragraphs.map((p, i) => <p key={i} className="process-diagnosis">{p}</p>)}
        {debrief.next_time && <p className="process-next"><b>Next time:</b> {debrief.next_time}</p>}
        {debrief.pattern && <p className="process-next"><b>Across your recent solves:</b> {debrief.pattern}</p>}
        {well.length > 0 && <details className="annotate-more"><summary>What went well</summary>
          <ul className="process-list">{well.map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
      </div>
    );
  }
  if (!review) return null;
  return <>
    {review.diagnosis && <p className="process-diagnosis">{review.diagnosis}</p>}
    {review.takeaway && <p className="process-next"><b>Next time:</b> {review.takeaway}</p>}
  </>;
}
