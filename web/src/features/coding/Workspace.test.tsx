import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Workspace } from "./Workspace";
import { api } from "@/lib/api";
import { useLayout } from "@/features/editor/editor-store";
import type { Attempt, Exercise } from "./types";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
vi.mock("./CodeViewer", () => ({ CodeViewer: ({ path, focus, onPick, references }: { path: string; focus?: { start: number }; onPick: (a: number, b: number, extend: boolean) => void; references: { start: number }[] }) => <div data-testid="code">{path}:{focus?.start || ""}<span data-testid="highlights">{references.map((r) => r.start).join(",")}</span><button onClick={() => onPick(1, 1, false)}>Reference first line</button></div> }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
const exercise: Exercise = { id: "ex", mode: "reading", category: "localisation", language: "python", difficulty: 2, skills: [], title: "Trace writes", task: "Find the cause", files: { "a.py": "a = 1\n", "b.py": "b = 2\n" }, editable: [], readonly: true, can_run: false, hint_count: 3, curated: true, minutes: null, assistant: false };
const attempt: Attempt = { id: "at", mode: "reading", category: "localisation", status: "open", started_at: Date.now() / 1000, explanation: "", hints_used: 0, revision: 1, refs: [], hints: [] };
beforeEach(() => { localStorage.clear(); useLayout.setState({ layout: {} }); vi.mocked(api).mockReset(); });

it("requests a hint from the shared sidebar, shows the conversation and focuses its code reference", async () => {
  vi.mocked(api).mockResolvedValue({ revision: 2, chat: [
    { id: "u", role: "user", text: "Give me a hint" },
    { id: "c", role: "assistant", text: "Trace this call. [b.py:1]", refs: [{ path: "b.py", start: 1, end: 1 }] },
  ] });
  render(<Workspace exercise={exercise} attempt={attempt} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  const coach = screen.getByRole("complementary", { name: "Coach" });
  fireEvent.click(within(coach).getByRole("button", { name: "Give me a hint" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/coding/attempts/at/coach", "POST", { message: "", files: {}, explanation: "" }));
  await waitFor(() => expect(screen.getByTestId("code")).toHaveTextContent("b.py:1"));
  expect(within(coach).getByRole("button", { name: "b.py:1" })).toBeInTheDocument();
  fireEvent.click(within(coach).getByRole("button", { name: "Hide the coach" }));
  expect(useLayout.getState().layout.coach).toBe(true);
  fireEvent.click(within(coach).getByRole("button", { name: "Show the coach" }));
  expect(useLayout.getState().layout.coach).toBe(false);
});

it("shows an ended attempt with a frozen clock and saved explanation", () => {
  render(<Workspace exercise={exercise} attempt={{ ...attempt, status: "abandoned", started_at: 1, elapsed_sec: 80, explanation: "My saved explanation" }} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  expect(screen.getByLabelText("Time on this exercise")).toHaveTextContent("1:20");
  expect(screen.getByText("My saved explanation")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Submit$/ })).not.toBeInTheDocument();
});

it("runs a practice interview in the rail: the interviewer opens, you talk, and Finish shows the debrief", async () => {
  const onAttempt = vi.fn();
  vi.mocked(api).mockImplementation(async (path: string, _m?: string, body?: unknown) => {
    if (path.endsWith("/interview/finish")) return { attempt: { ...attempt, status: "submitted", via: "interview" } };
    const said = (body as { text: string }).text;
    return { revision: 3, interview: { started_at: 1, turns: [
      ...(said ? [{ id: "y", role: "you", text: said, at: 2 }] : []),
      { id: "m", role: "interviewer", kind: said ? "event" : "question", text: said ? "The ledger is timing out. [a.py:1]" : "Where would you start?", refs: said ? [{ path: "a.py", start: 1, end: 1 }] : [], at: 3 },
    ] } };
  });
  render(<Workspace exercise={{ ...exercise, category: "walkthrough" }} attempt={attempt} onAttempt={onAttempt} onNext={vi.fn()} onExit={vi.fn()} />);
  const coach = screen.getByRole("complementary", { name: "Coach" });
  fireEvent.click(within(coach).getByRole("tab", { name: "Interview" }));
  fireEvent.click(within(coach).getByRole("button", { name: "Start the interview" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/coding/attempts/at/interview", "POST", { text: "", files: {} }));
  expect(await within(coach).findByText("Where would you start?")).toBeInTheDocument();
  expect(within(coach).queryByRole("button", { name: "Finish and debrief" })).not.toBeInTheDocument();   // nothing said yet
  expect(screen.getByRole("textbox", { name: "Answer 1: Request flow" })).toBeInTheDocument();
});

it("shows the Kotlin idioms of an exercise in the brief, folded", () => {
  render(<Workspace exercise={{ ...exercise, language: "kotlin", idioms: [{ kotlin: "a ?: b", java: "a != null ? a : b", note: "Elvis" }] }} attempt={attempt} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  expect(screen.getByText(/Kotlin you'll meet here/)).toBeInTheDocument();
  expect(screen.getByText("a ?: b")).toBeInTheDocument();
});

const walkthrough: Exercise = { ...exercise, category: "walkthrough", task: "A checkout request.\n\n1. Trace the request.\n2. Which state is shared?\n3. What if the ledger throws `Unavailable`?\n4. How would you test the retry?" };

it("keeps separate answers, targets references to the selected question, and submits all answers together", async () => {
  vi.mocked(api).mockResolvedValue({ revision: 2 });
  render(<Workspace exercise={walkthrough} attempt={attempt} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Answer 1: Request flow" }), { target: { value: "The controller calls the service." } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Mark question 1 done" }));
  fireEvent.click(screen.getByRole("button", { name: /3. Failure and retry/ }));
  const failure = await screen.findByRole("textbox", { name: "Answer 3: Failure and retry" });
  expect(screen.getByText(/What if the ledger throws/)).toBeVisible();
  fireEvent.change(failure, { target: { value: "The balance is changed before failure. " } });
  fireEvent.click(screen.getByRole("button", { name: "Reference first line" }));
  await waitFor(() => expect((failure as HTMLTextAreaElement).value).toContain("[a.py:1]"));
  fireEvent.click(screen.getByRole("button", { name: /1. Request flow/ }));
  const trace = await screen.findByRole("textbox", { name: "Answer 1: Request flow" });
  expect(trace).toHaveValue("The controller calls the service.");
  expect(screen.getByRole("checkbox", { name: "Mark question 1 done" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Review answers" }));
  expect(await screen.findByText(/2 questions have no answer/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Submit answers" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/coding/attempts/at/submit", "POST", expect.objectContaining({
    explanation: expect.stringContaining("The balance is changed before failure."),
    answers: expect.objectContaining({ trace: { text: "The controller calls the service.", done: true }, failure: { text: expect.stringContaining("[a.py:1]"), done: false } }),
  })));
});

it("preserves legacy drafts and restores saved structured answers on resume", async () => {
  vi.mocked(api).mockResolvedValue({ revision: 2 });
  const first = render(<Workspace exercise={walkthrough} attempt={{ ...attempt, explanation: "An earlier answer [a.py:1]." }} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  expect(screen.getByLabelText("Earlier draft")).toHaveValue("An earlier answer [a.py:1].");
  fireEvent.change(screen.getByRole("textbox", { name: "Answer 1: Request flow" }), { target: { value: "Trace draft." } });
  fireEvent.blur(screen.getByRole("textbox", { name: "Answer 1: Request flow" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/coding/attempts/at", "PUT", expect.objectContaining({ answers: expect.objectContaining({ earlier_draft: "An earlier answer [a.py:1]." }) })));
  const body = vi.mocked(api).mock.calls.find(([, method]) => method === "PUT")![2] as { answers: Attempt["answers"] };
  first.unmount();
  render(<Workspace exercise={walkthrough} attempt={{ ...attempt, answers: body.answers }} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  expect(screen.getByRole("textbox", { name: "Answer 1: Request flow" })).toHaveValue("Trace draft.");
  expect(screen.getByLabelText("Earlier draft")).toHaveValue("An earlier answer [a.py:1].");
});

it("shows a save failure, prevents leaving, and lets the user retry", async () => {
  const onExit = vi.fn();
  vi.mocked(api).mockRejectedValue(new Error("offline"));
  render(<Workspace exercise={walkthrough} attempt={attempt} onAttempt={vi.fn()} onNext={vi.fn()} onExit={onExit} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Answer 1: Request flow" }), { target: { value: "An unsaved draft." } });
  fireEvent.click(screen.getByRole("button", { name: "‹ Back" }));
  expect(await screen.findByText("Couldn’t save")).toBeVisible();
  expect(onExit).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValue({ revision: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
  expect(await screen.findByText("Saved")).toBeVisible();
});

it("restores each file's focus when switching and keeps references highlighted", async () => {
  vi.mocked(api).mockResolvedValue({ revision: 2 });
  render(<Workspace exercise={exercise} attempt={attempt} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Reference first line" }));
  fireEvent.click(screen.getByRole("button", { name: "b.py" }));
  expect(screen.getByTestId("code")).toHaveTextContent("b.py:");
  fireEvent.click(within(screen.getByRole("navigation", { name: "Files" })).getByRole("button", { name: /^a.py/ }));
  expect(screen.getByTestId("code")).toHaveTextContent("a.py:1");
  expect(screen.getByTestId("highlights")).toHaveTextContent("1");
});

it("gives grading its own full workspace and reveals code beside feedback when a reference is opened", () => {
  const reviewed: Attempt = { ...attempt, status: "submitted", review: {
    expected_behaviour: "", execution_path: "", root_cause: "", interactions: "", model_answer: "A complete answer.", fix_summary: "",
    findings: [{ id: "f1", key: true, text: "Check the caller.", locations: [{ path: "b.py", start: 1, end: 1 }] }],
  } };
  const { container } = render(<Workspace exercise={exercise} attempt={reviewed} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  const feedback = screen.getByRole("region", { name: "Grading feedback" });
  expect(feedback.closest(".cw-result-layout")).toHaveClass("review-expanded");
  expect(container.querySelector(".editor-console")).toBeNull();
  fireEvent.click(within(feedback).getByRole("button", { name: "b.py:1" }));
  expect(feedback.closest(".cw-result-layout")).not.toHaveClass("review-expanded");
  expect(screen.getByTestId("code")).toHaveTextContent("b.py:1");
  fireEvent.click(screen.getByRole("button", { name: "Expand feedback" }));
  expect(feedback.closest(".cw-result-layout")).toHaveClass("review-expanded");
});

it("asks for the exact output of the exercise's program and saves and submits it with the answer", async () => {
  vi.mocked(api).mockResolvedValue({ revision: 2, attempt: { ...attempt, status: "submitted" } });
  const predicting = { ...exercise, category: "comprehension", predict: { entry: "demo.py" }, minutes: 20 };
  render(<Workspace exercise={predicting} attempt={attempt} onAttempt={vi.fn()} onNext={vi.fn()} onExit={vi.fn()} />);
  expect(screen.getByLabelText("Time on this exercise")).toHaveTextContent("/ 20:00");
  const box = screen.getByLabelText("What demo.py prints");
  fireEvent.change(box, { target: { value: "total=11\nitems=2" } });
  fireEvent.blur(box);
  await waitFor(() => expect(api).toHaveBeenCalledWith("/coding/attempts/at", "PUT", expect.objectContaining({ predicted: "total=11\nitems=2" })));
});
