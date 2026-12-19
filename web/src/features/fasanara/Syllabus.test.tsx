import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { COMPANIES } from "@/lib/companies";
import { SYLLABUS } from "./data/syllabus";
import { SyllabusView } from "./Syllabus";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
afterEach(cleanup);

describe("Fasanara syllabus", () => {
  it("has unique topic ids the server accepts, and links only to pages that exist", () => {
    const topics = SYLLABUS.flatMap((t) => t.topics);
    expect(new Set(topics.map((t) => t.id)).size).toBe(topics.length);
    const views = COMPANIES[0].views.map(([v]) => v);
    for (const t of topics) {
      expect(t.id).toMatch(/^[a-z0-9-]{1,60}$/);
      if (t.view) expect(views).toContain(t.view);
    }
  });

  it("shows the saved confidence, saves a change, and says when a save fails", async () => {
    let fail = false;
    vi.mocked(api).mockImplementation(async (_path: string, method?: string) => {
      if (method !== "PUT") return { levels: { "data-flow": "medium" } };
      if (fail) throw new Error("down");
      return {};
    });
    render(<QueryClientProvider client={new QueryClient()}><SyllabusView /></QueryClientProvider>);
    const select = screen.getByLabelText("Confidence: The path of one fill") as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("medium"));
    fireEvent.change(select, { target: { value: "high" } });
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(select.value).toBe("high");
    expect(api).toHaveBeenCalledWith("/fasanara/confidence/data-flow", "PUT", { level: "high" });
    fail = true;
    fireEvent.change(select, { target: { value: "low" } });
    expect(await screen.findByText("Not saved")).toBeTruthy();
    expect(select.value).toBe("high");
  });
});
