// The Companies section: one entry per company being interviewed with. Its pages live in features/<company>;
// this list is what the sidebar, the section home and the palette read, so it stays free of page code.

export interface Company { id: string; name: string; role: string; stage: string; blurb: string; views: [string, string][] }

export const COMPANIES: Company[] = [
  {
    id: "fasanara",
    name: "Fasanara",
    role: "Java engineer",
    stage: "Take-home review",
    blurb: "A Hyperliquid position tracker in Java 21, Kafka and Postgres. Its architecture, data model, failure scenarios, every decision and a grill of the questions the review can ask.",
    views: [
      ["overview", "Overview"], ["syllabus", "Syllabus"], ["architecture", "Architecture"], ["data", "Data model"], ["kafka", "Kafka"], ["flows", "Scenarios"],
      ["algorithms", "Algorithms"], ["code", "Code map"], ["decisions", "Decisions"], ["questions", "Design questions"],
      ["limits", "Limits and cuts"], ["pitfalls", "AI pitfalls"], ["numbers", "Numbers"], ["grill", "Grill me"], ["demo", "Demo script"],
      ["quiz", "Multiple choice"],
    ],
  },
];
