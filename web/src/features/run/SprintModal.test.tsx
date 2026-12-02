import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { SprintModal } from "./SprintModal";
import { ToastProvider } from "@/lib/toast";
import * as apiModule from "@/lib/api";

afterEach(() => vi.restoreAllMocks());

const CATS = ["Arrays & Hashing", "Two Pointers", "Sliding Window"];
const setup = {
  prefs: { difficulties: ["Medium"], categories: [], size: 10, seconds: 60, ai: false }, sizes: [10, 20, 30], seconds: [30, 60, 90],
  difficulties: ["Easy", "Medium", "Hard"], llm_enabled: false,
  categories: CATS.map((name) => ({ name, pool: { Easy: 1, Medium: 4, Hard: 0 }, answered: 0, correct: 0 })),
  catalog: { synced_at: Date.now() / 1000, total: 3000, syncing: false },
  ai: { available: true, block_size: 5, categories: {} },
};
const round = { round_id: "r1", started_at: Date.now() / 1000, prefs: setup.prefs, llm_enabled: false, reps: [
  { key: "minimum-window-substring", slug: "minimum-window-substring", title: "Minimum Window Substring", display_title: "Minimum Window Substring",
    difficulty: "Hard", category: "Sliding Window", source: "catalog", content_html: "<p>Given two strings s and t...</p>", reason: "From the full LeetCode catalogue." },
] };

function mockApi() {
  return vi.spyOn(apiModule, "api").mockImplementation(async (path: string) => {
    if (path === "/sprint/active") return { active: null };
    if (path === "/sprint/setup") return setup;
    if (path === "/sprint/start") return round;
    if (path === "/sprint/submit") return { verdict: "partial", actual_category: "Sliding Window", accepted: ["Sliding Window", "Two Pointers"],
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

  await act(async () => { fireEvent.keyDown(window, { key: "2" }); });
  expect(screen.getByRole("radio", { name: /Two Pointers/ }).getAttribute("aria-checked")).toBe("true");
  fireEvent.change(screen.getByLabelText(/What gave it away/), { target: { value: "shrink from the left" } });
  await act(async () => { fireEvent.keyDown(screen.getByLabelText(/What gave it away/), { key: "Enter" }); });

  expect(await screen.findByText("Partly right")).toBeTruthy();
  expect(screen.getByText("Expand right, shrink left while the window still covers t")).toBeTruthy();
  expect(api).toHaveBeenCalledWith("/sprint/submit", "POST", expect.objectContaining({ slug: "minimum-window-substring", predicted_category: "Two Pointers", why: "shrink from the left" }));

  await act(async () => { await qc.invalidateQueries(); });
  expect(api.mock.calls.filter(([p]) => p === "/sprint/start")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: /See results/ }));
  expect(await screen.findByText(/Run the miss again/)).toBeTruthy();
});
