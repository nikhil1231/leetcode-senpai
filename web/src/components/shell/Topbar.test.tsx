import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/lib/toast";
import { Topbar } from "./Topbar";

let path = "/";
vi.mock("next/navigation", () => ({ usePathname: () => path }));
vi.mock("@/lib/api", () => ({ api: vi.fn(async (p: string) => {
  if (p === "/leetcode-status") return { state: "expired" };
  if (p === "/timed-sessions") return { activities: [], server_now: 0 };
  return { solved: 100, total_problems: 165, due_reviews: 105, streak: 0, xp_today: 0, drills_today: 0, leeches: 0 };
}) }));
afterEach(cleanup);
const mount = (p: string) => {
  path = p;
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider><Topbar /></ToastProvider></QueryClientProvider>);
};

it("shows the solve figures and the cookie warning in LeetCode", async () => {
  mount("/leetcode/today");
  expect(await screen.findByText("LeetCode cookie expired")).toBeInTheDocument();
  expect(await screen.findByText("Solved")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start any problem" })).toBeInTheDocument();
});

it("keeps them out of a company's pages", async () => {
  mount("/companies/fasanara/quiz");
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByText(/LeetCode/)).toBeNull();
  expect(screen.queryByText("Solved")).toBeNull();
  expect(screen.queryByRole("button", { name: "Start any problem" })).toBeNull();
  expect(screen.getByRole("button", { name: "Ask AI about this page" })).toBeInTheDocument();
});
