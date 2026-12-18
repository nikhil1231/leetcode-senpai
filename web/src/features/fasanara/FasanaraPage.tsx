"use client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useHeading } from "@/lib/heading";
import { Loader } from "@/components/ui/Loader";

// Temporary (until the Fasanara final round): multiple choice on the take-home, from the same bank as Codi's cards.
// Quickfire's card and options. Previously wrong and unseen questions come first (server/fasanara.py).
export interface Question {
  slug: string; subtopic: string; prompt: string; options: string[]; answer: number; why: string; claim: string; status: "new" | "wrong" | "right";
}
const LETTERS = "ABCD";

export function FasanaraPage() {
  useHeading("Fasanara", "Multiple choice on the take-home");
  // Never kept or refetched under the reader: saving an answer changes the order, which must not swap the question.
  const q = useQuery<{ questions: Question[] }>({ queryKey: ["fasanara"], queryFn: () => api("/fasanara"), staleTime: Infinity, gcTime: 0 });
  const [queue, setQueue] = useState<Question[] | null>(null);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState("");
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (q.data && !queue) setQueue(q.data.questions); }, [q.data, queue]);

  if (q.error && !queue) return <div className="empty"><p>{(q.error as Error).message}</p><button className="button" type="button" onClick={() => q.refetch()}>Try again</button></div>;
  if (!queue) return <Loader message="Loading the questions…" />;
  const current = queue[index];
  if (!current) return <p className="empty">No questions yet.</p>;
  const answered = queue.filter((x) => x.status !== "new").length;
  const right = queue.filter((x) => x.status === "right").length;
  const done = picked !== null;

  const save = (slug: string, pick: number) => {
    setError("");
    api("/fasanara/answer", "POST", { slug, pick }).catch(() => setError("That answer didn’t save, so it may be asked again."));
  };
  const choose = (i: number) => {
    if (done) return;
    setPicked(i);
    setQueue(queue.map((x) => (x.slug === current.slug ? { ...x, status: i === x.answer ? "right" : "wrong" } : x)));
    save(current.slug, i);
  };
  const next = async () => {
    setError("");
    if (index + 1 < queue.length) setIndex(index + 1);
    else {   // been through them all: fetch the new order (wrong ones first)
      const fresh = await q.refetch();
      if (fresh.error || !fresh.data) { setError("Couldn’t load the next round. Try again."); return; }
      setQueue(fresh.data.questions);
      setIndex(0);
    }
    setPicked(null);
    top.current?.scrollIntoView?.({ block: "start" });
  };

  return (
    <div className="light-workspace" ref={top}>
      <div className="light-run-bar">
        <span className="light-run-title">{answered} of {queue.length} answered</span>
        <span className="light-tally">{right} right · {answered - right} to revisit</span>
      </div>
      <article className="light-question">
        <div className="light-question-meta">{current.subtopic}</div>
        <h2 className="light-prompt">{current.prompt}</h2>
        <div className="light-options" role="group" aria-label="Answer choices">
          {current.options.map((option, i) => (
            <button key={`${current.slug}-${i}`} type="button" disabled={done} onClick={() => choose(i)}
              className={`light-option${done && i === current.answer ? " is-correct" : ""}${done && i === picked && i !== current.answer ? " is-wrong" : ""}`}>
              <kbd className="light-key">{LETTERS[i]}</kbd><span>{option}</span></button>
          ))}
        </div>
        <p className="light-error" role="alert">{error}</p>
        <div aria-live="polite">
          {done && (
            <>
              <section className={`light-feedback ${picked === current.answer ? "is-correct" : ""}`}>
                <h3>{picked === current.answer ? "Correct" : `Not quite. It’s ${LETTERS[current.answer]}`}</h3>
                <p>{current.why}</p>
                <details className="light-walkthrough"><summary>The fuller answer</summary><p>{current.claim}</p></details>
              </section>
              <div className="light-actions"><button className="button is-primary" type="button" onClick={() => void next()}>Next</button></div>
            </>
          )}
        </div>
      </article>
    </div>
  );
}
