import { act, render } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { Providers } from "./providers";
import * as apiModule from "./api";
import { queryClient } from "./query-client";

describe("LogWatcher in Providers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    queryClient.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    queryClient.clear();
  });

  it("surfaces fetched log warnings as toasts", async () => {
    let callCount = 0;
    vi.spyOn(apiModule, "api").mockImplementation(async (path: string) => {
      if (path === "/config") return { log_toast_level: "warning" };
      if (path === "/rev") {
        return { writes: 1, date: "2026-11-23", boot: "test" };
      }
      if (path.startsWith("/logs/warnings")) {
        callCount++;
        if (callCount === 1) {
          // Initial cursor query
          return { boot: "first", latest_id: 10, events: [] };
        }
        // Next poll returns a new warning
        return {
          boot: "first",
          latest_id: 11,
          events: [
            {
              id: 11,
              t: 1234567,
              level: "WARNING",
              name: "server.llm",
              message: "LocalRouter failed; falling back to OpenRouter",
            },
          ],
        };
      }
      return {};
    });

    render(
      <Providers>
        <div>app content</div>
      </Providers>
    );

    // Run initial mount promises
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    // Advance 3 seconds to trigger polling
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });

    const toastEl = document.getElementById("toast")!;
    expect(toastEl.textContent).toContain("Warning: LocalRouter failed; falling back to OpenRouter");
    expect(toastEl.classList.contains("hidden")).toBe(false);
  });

  it("shows errors even when a restarted server's cursor is lower", async () => {
    const error = { id: 1, t: 1234567, level: "ERROR", name: "server.coding", message: "Examiner failed" };
    const api = vi.spyOn(apiModule, "api").mockImplementation(async (path) => {
      if (path === "/logs/warnings") return { boot: "first", latest_id: 100, events: [] };
      if (path === "/logs/warnings?since=100&boot=first") return { boot: "second", latest_id: 1, events: [error] };
      return {};
    });

    render(<Providers><div>app content</div></Providers>);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(document.getElementById("toast")).toHaveTextContent("Error: Examiner failed");
    expect(api).toHaveBeenCalledWith("/logs/warnings?since=100&boot=first");
  });

  it.each([
    ["none", "CRITICAL", false],
    ["error", "WARNING", false],
    ["error", "ERROR", true],
    ["error", "CRITICAL", true],
    ["warning", "INFO", false],
    ["warning", "WARNING", true],
    ["info", "INFO", true],
    ["info", "DEBUG", false],
  ])("filters %s toasts at %s severity (shown: %s)", async (minimum, level, shown) => {
    const event = { id: 1, t: 1, level, name: "server.llm", message: "Log message" };
    const api = vi.spyOn(apiModule, "api").mockImplementation(async (path) => {
      if (path === "/config") return { log_toast_level: minimum };
      if (path === "/logs/warnings") return { boot: "test", latest_id: 0, events: [] };
      if (path.startsWith("/logs/warnings?")) return { boot: "test", latest_id: 1, events: [event] };
      return {};
    });
    render(<Providers><div>app content</div></Providers>);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(document.getElementById("toast")!.classList.contains("hidden")).toBe(!shown);
    if (shown) expect(document.getElementById("toast")).toHaveTextContent(`${level === "INFO" ? "Info" : level === "WARNING" ? "Warning" : "Error"}: Log message`);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(api).toHaveBeenCalledWith("/logs/warnings?since=1&boot=test");
  });

  it("applies a saved threshold to the existing stream without replaying muted events", async () => {
    let stream: { onmessage?: (event: { data: string }) => void; close: () => void };
    const close = vi.fn();
    vi.stubGlobal("EventSource", class {
      close = close;
      constructor() { stream = this; }
    });
    try {
      const api = vi.spyOn(apiModule, "api").mockImplementation(async (path) => {
        if (path === "/config") return { log_toast_level: "none" };
        if (path === "/logs/warnings") return { boot: "test", latest_id: 0, events: [] };
        return { boot: "test", latest_id: 2, events: [] };
      });
      render(<Providers><div>app content</div></Providers>);
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      const send = (id: number, level: string) => stream.onmessage!({ data: JSON.stringify({ id, level, message: "Model fallback" }) });
      act(() => send(1, "ERROR"));
      expect(document.getElementById("toast")).toHaveClass("hidden");
      await act(async () => { queryClient.setQueryData(["api", "/config"], { log_toast_level: "info" }); await vi.advanceTimersByTimeAsync(10); });
      act(() => send(1, "ERROR"));
      expect(document.getElementById("toast")).toHaveClass("hidden");
      act(() => send(2, "INFO"));
      expect(document.getElementById("toast")).toHaveTextContent("Info: Model fallback");
      expect(close).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(api).toHaveBeenCalledWith("/logs/warnings?since=2&boot=test");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
