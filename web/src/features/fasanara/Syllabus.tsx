"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { SYLLABUS } from "./data/syllabus";

// The syllabus: what to study, most important first, with a confidence to mark against each row. The mark is saved
// on the server so phone and laptop agree; nothing else reads it.
type Level = "" | "low" | "medium" | "high";
interface Saved { levels: Record<string, Level> }
const KEY = ["fasanara-confidence"];

export function SyllabusView() {
  const client = useQueryClient();
  const q = useQuery<Saved>({ queryKey: KEY, queryFn: () => api("/fasanara/confidence") });
  const [saving, setSaving] = useState<Record<string, Level>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});

  const save = async (id: string, level: Level) => {
    setSaving((s) => ({ ...s, [id]: level }));
    setFailed((f) => ({ ...f, [id]: false }));
    try {
      await api(`/fasanara/confidence/${id}`, "PUT", { level: level || null });
      await client.cancelQueries({ queryKey: KEY });
      client.setQueryData<Saved>(KEY, (old) => ({ levels: { ...old?.levels, [id]: level } }));
    } catch {
      setFailed((f) => ({ ...f, [id]: true }));   // the dropdown goes back to what is saved
    } finally {
      setSaving((s) => { const rest = { ...s }; delete rest[id]; return rest; });
    }
  };

  return (
    <div className="fz-stack">
      <p className="fz-intro">Go across every row at a shallow level first, then come back and go deeper. A topic name in colour opens the study page that covers it.</p>
      {q.error && !q.data && (
        <p className="fz-syl-error" role="alert">Couldn’t load your saved confidence. <button className="button" type="button" onClick={() => void q.refetch()}>Try again</button></p>
      )}
      {SYLLABUS.map((tier, n) => (
        <section key={tier.name} className="fz-card fz-syl">
          <h3>{n + 1}. {tier.name}</h3>
          <p className="fz-muted">{tier.note}</p>
          <table>
            <thead><tr><th scope="col">Topic</th><th scope="col">Subtopics</th><th scope="col">Confidence</th></tr></thead>
            <tbody>
              {tier.topics.map((row) => {
                const level = saving[row.id] ?? q.data?.levels[row.id] ?? "";
                return (
                  <tr key={row.id}>
                    <th scope="row">{row.view ? <Link href={`/companies/fasanara/${row.view}`}>{row.topic}</Link> : row.topic}</th>
                    <td className="fz-syl-sub">{row.subtopics}</td>
                    <td className="fz-syl-mark">
                      <select className={level ? `is-${level}` : ""} aria-label={`Confidence: ${row.topic}`} value={level}
                        disabled={!q.data || row.id in saving} onChange={(e) => void save(row.id, e.target.value as Level)}>
                        <option value="">–</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                      {failed[row.id] && <span className="fz-syl-error" role="alert">Not saved</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
