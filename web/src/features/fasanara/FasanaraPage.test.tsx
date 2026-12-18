import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { FasanaraPage } from "./FasanaraPage";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
vi.mock("@/lib/heading", () => ({ useHeading: () => {} }));
afterEach(cleanup);

const question = (slug: string) => ({ slug, subtopic: "Limits", prompt: `Question ${slug}?`, options: ["one", "two", "three", "four"], answer: 1, why: "Because two.", claim: "Long form.", status: "new" });

describe("FasanaraPage", () => {
  it("marks a tap once, explains it, counts it and moves on", async () => {
    vi.mocked(api).mockImplementation(async (path: string) => (path === "/fasanara" ? { questions: [question("a"), question("b")] } : { right: false }));
    render(<QueryClientProvider client={new QueryClient()}><FasanaraPage /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /three/ }));
    expect(screen.getByText("Not quite. It’s B")).toBeTruthy();
    expect(screen.getByText("Because two.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /two/ }));   // already answered: nothing more happens
    expect(vi.mocked(api).mock.calls.filter((c) => c[0] === "/fasanara/answer")).toEqual([["/fasanara/answer", "POST", { slug: "a", pick: 2 }]]);
    expect(screen.getByText("1 of 2 answered")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Question b?")).toBeTruthy();
  });
});
