import { PART_LABELS, type WalkthroughAnswers, type WalkthroughPart } from "./types";

export const PARTS: WalkthroughPart[] = ["trace", "state", "failure", "test"];
export const QUESTION_TITLES = ["Request flow", "Shared state", "Failure and retry", "Test"];
const FALLBACK_QUESTIONS = [
  "Trace this request from where it enters to where it returns: which functions run, in which order, across which files.",
  "What state is shared, between which components or requests, and what protects it?",
  "What happens if the named call fails? What does the caller see, and what happens when it retries?",
  "Describe the test you'd write: its setup, the failure you'd inject and what it asserts.",
];

// Existing tasks contain four numbered Markdown prompts. Keep their exact scenario-specific wording.
export function walkthroughTask(task: string) {
  const matches = [...task.matchAll(/^\s{0,3}([1-4])[.)]\s+/gm)];
  if (matches.length !== 4 || matches.some((m, i) => Number(m[1]) !== i + 1)) {
    return { scenario: task, questions: FALLBACK_QUESTIONS };
  }
  return {
    scenario: task.slice(0, matches[0].index).trim(),
    questions: matches.map((m, i) => task.slice(m.index! + m[0].length, matches[i + 1]?.index ?? task.length).trim()),
  };
}

export function newAnswers(earlier_draft = ""): WalkthroughAnswers {
  return { trace: { text: "", done: false }, state: { text: "", done: false }, failure: { text: "", done: false }, test: { text: "", done: false }, earlier_draft };
}

// The examiner, coach, reference parser and older reviews still consume a single labelled explanation.
export function answerExplanation(answers: WalkthroughAnswers) {
  if (PARTS.every((p) => !answers[p].text)) return answers.earlier_draft;
  const text = PARTS.map((part, i) => `## ${i + 1}. ${PART_LABELS[part]}\n${answers[part].text}`).join("\n\n");
  return text + (answers.earlier_draft ? `\n\n## Earlier draft\n${answers.earlier_draft}` : "");
}

export const shortReference = (path: string, start: number, end: number) =>
  `${path.split("/").pop()}:${start}${end > start ? `–${end}` : ""}`;
