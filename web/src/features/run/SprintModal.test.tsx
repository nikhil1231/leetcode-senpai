import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { SprintModal } from "./SprintModal";
import { ToastProvider } from "@/lib/toast";
import * as apiModule from "@/lib/api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const PATS = [["hash", "Hash map / counting"], ["prefix", "Prefix sums"], ["two_pointers", "Two pointers"], ["sliding_window", "Sliding window"]];
const setup = {
  prefs: { difficulties: ["Medium"], patterns: [], size: 10, seconds: 60, ai: false }, sizes: [10, 20, 30], seconds: [30, 60, 90],
  difficulties: ["Easy", "Medium", "Hard"], llm_enabled: false, groups: ["Arrays and strings"],
  patterns: PATS.map(([id, label]) => ({ id, label, group: "Arrays and strings", pool: { Easy: 1, Medium: 4, Hard: 0 }, answered: 0, correct: 0 })),
  catalog: { synced_at: Date.now() / 1000, total: 3000, syncing: false },
  ai: { available: true, block_size: 5, patterns: {} },
};
const round = { round_id: "r1", started_at: Date.now() / 1000, prefs: setup.prefs, llm_enabled: false, reps: [
  { key: "minimum-window-substring", slug: "minimum-window-substring", title: "Minimum Window Substring", display_title: "Minimum Window Substring",
    difficulty: "Hard", pattern: "sliding_window", category: "Sliding Window", source: "catalog", content_html: "<p>Given two strings s and t...</p>", reason: "From the full LeetCode catalogue." },
] };

function mockApi() {
  return vi.spyOn(apiModule, "api").mockImplementation(async (path: string) => {
    if (path === "/sprint/active") return { active: null };
    if (path === "/sprint/setup") return setup;
    if (path === "/sprint/start") return round;
    if (path === "/sprint/submit") return { verdict: "partial", pattern: "sliding_window", actual_category: "Sliding window", accepted: ["sliding_window", "two_pointers"],
      signal: null, key_ideas: ["Expand right, shrink left while the window still covers t"], tags: ["Hash Table", "Sliding Window"], attempt_id: "a1" };
    if (path === "/sprint/grade") return { results: [] };
    return {};
  });
}

it("goes from the settings to a rep, answers by key and shows the verdict and signal at once", async () => {
  const api = mockApi();
  const qc = new QueryClient();
  render(<QueryClientProvider client={qc}><ToastProvider><SprintModal onClose={vi.fn()} /></ToastProvider></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Start 10 reps/ }));
  expect(await screen.findByText("Given two strings s and t...")).toBeTruthy();
  expect(api).toHaveBeenCalledWith("/sprint/start", "POST", { prefs: setup.prefs });

  await act(async () => { fireEvent.keyDown(window, { key: "3" }); });
  expect(screen.getByRole("radio", { name: /Two pointers/ }).getAttribute("aria-checked")).toBe("true");
  fireEvent.change(screen.getByLabelText(/What gave it away/), { target: { value: "shrink from the left" } });
  await act(async () => { fireEvent.keyDown(screen.getByLabelText(/What gave it away/), { key: "Enter" }); });

  expect(await screen.findByText("Partly right")).toBeTruthy();
  expect(screen.getByText("Expand right, shrink left while the window still covers t")).toBeTruthy();
  expect(screen.getByText("Sliding window")).toBeTruthy();
  expect(screen.getByText(/also accepted: Two pointers/)).toBeTruthy();
  expect(api).toHaveBeenCalledWith("/sprint/submit", "POST", expect.objectContaining({ slug: "minimum-window-substring", predicted_pattern: "two_pointers", why: "shrink from the left" }));

  await act(async () => { await qc.invalidateQueries(); });
  expect(api.mock.calls.filter(([p]) => p === "/sprint/start")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: /See results/ }));
  expect(await screen.findByText(/Run the miss again/)).toBeTruthy();
});

it("keeps the last answer on screen when answering it ends the timed session", async () => {
  mockApi();
  const onClose = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider><SprintModal onClose={onClose} /></ToastProvider></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Start 10 reps/ }));
  await screen.findByText("Given two strings s and t...");
  const ended = () => window.dispatchEvent(new CustomEvent("timed-sessions-status", { detail: { server_now: Date.now() / 1000 + 5, activities: [] } }));

  await act(async () => { fireEvent.keyDown(window, { key: "4" }); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Answer/ })); });
  expect(await screen.findByText("Partly right")).toBeTruthy();
  await act(async () => { ended(); });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /See results/ })).toBeTruthy();
});

it("still closes when the session is ended elsewhere mid-round", async () => {
  mockApi();
  const onClose = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider><SprintModal onClose={onClose} /></ToastProvider></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Start 10 reps/ }));
  await screen.findByText("Given two strings s and t...");
  await act(async () => { window.dispatchEvent(new CustomEvent("timed-sessions-status", { detail: { server_now: Date.now() / 1000 + 5, activities: [] } })); });
  expect(onClose).toHaveBeenCalled();
});
