"use client";
import Link from "next/link";
import { useHeading } from "@/lib/heading";
import { COMPANIES } from "@/lib/companies";

// /companies: one card per company, with a link to each of its pages.
export function CompaniesHome() {
  useHeading("Companies", "Prep for one company's process at a time");
  return (
    <div className="co-home">
      <p className="co-intro">Each company gets its own pages here: the take-home you sent them, their rounds and the questions they ask. The general prep stays in the other sections.</p>
      <div className="co-grid">
        {COMPANIES.map((c) => (
          <article key={c.id} className="co-card">
            <header>
              <div>
                <span className="co-stage">{c.stage}</span>
                <h2><Link href={`/companies/${c.id}`}>{c.name}</Link></h2>
                <p className="co-role">{c.role}</p>
              </div>
              <Link className="button is-primary" href={`/companies/${c.id}`}>Open</Link>
            </header>
            <p className="co-blurb">{c.blurb}</p>
            <nav className="co-links" aria-label={`${c.name} pages`}>
              {c.views.map(([v, label]) => <Link key={v} href={`/companies/${c.id}/${v}`}>{label}</Link>)}
            </nav>
          </article>
        ))}
      </div>
    </div>
  );
}
