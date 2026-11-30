import { render, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { CodeViewer } from "./CodeViewer";

// Use real CodeMirror state and decorations; record its view construction and navigation requests.
const recorded = vi.hoisted(() => ({ views: [] as { view: any; scrollTo: unknown }[], jumps: [] as number[] })); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock("@/features/editor/codemirror", async (original) => {
  const actual = await original<typeof import("@/features/editor/codemirror")>();
  let loaded: ReturnType<typeof actual.loadCodeMirror>;
  return { ...actual, loadCodeMirror: () => loaded ??= actual.loadCodeMirror().then((CM) => {
    class View extends CM.EditorView {
      constructor(config: ConstructorParameters<typeof CM.EditorView>[0]) {
        super(config); recorded.views.push({ view: this, scrollTo: config?.scrollTo });
      }
      static scrollIntoView(...args: Parameters<typeof CM.EditorView.scrollIntoView>) {
        recorded.jumps.push(args[0] as number); return CM.EditorView.scrollIntoView(...args);
      }
    }
    return { ...CM, EditorView: View };
  }) };
});

beforeEach(() => {
  recorded.views.length = 0; recorded.jumps.length = 0;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

const props = { code: "first\nsecond\nthird\nfourth\n", language: "text", onPick: vi.fn() };

it("restores a file's scroll snapshot and reference marks without jumping back to its old reference", async () => {
  const focus = { start: 2, end: 3, n: 1 };
  const a = { ...props, path: "a.txt", focus, references: [{ start: 1, end: 2 }] };
  const { rerender, container } = render(<CodeViewer {...a} />);
  await waitFor(() => expect(recorded.views).toHaveLength(1));
  await waitFor(() => expect(container.querySelectorAll(".cm-ref-line")).toHaveLength(3));
  const snapshot = recorded.views[0].view.scrollSnapshot();
  vi.spyOn(recorded.views[0].view, "scrollSnapshot").mockReturnValue(snapshot);
  expect(recorded.jumps).toHaveLength(1);
  rerender(<CodeViewer {...props} path="b.txt" />);
  await waitFor(() => expect(recorded.views).toHaveLength(2));
  expect(container.querySelectorAll(".cm-ref-line")).toHaveLength(0);
  rerender(<CodeViewer {...a} />);
  await waitFor(() => expect(recorded.views).toHaveLength(3));
  expect(recorded.views[2].scrollTo).toBe(snapshot);
  expect(recorded.jumps).toHaveLength(1);
  expect(container.querySelectorAll(".cm-ref-line")).toHaveLength(3);
  rerender(<CodeViewer {...a} focus={{ start: 4, end: 4, n: 2 }} />);
  expect(recorded.jumps).toHaveLength(2);
});

it("updates persistent reference highlights as answers change without scrolling the reader", async () => {
  const { rerender, container } = render(<CodeViewer {...props} path="a.txt" references={[{ start: 2, end: 3 }]} />);
  await waitFor(() => expect(container.querySelectorAll(".cm-ref-line")).toHaveLength(2));
  rerender(<CodeViewer {...props} path="a.txt" references={[{ start: 1, end: 1 }]} />);
  expect(container.querySelectorAll(".cm-ref-line")).toHaveLength(1);
  expect(recorded.views).toHaveLength(1);
  expect(recorded.jumps).toHaveLength(0);
  rerender(<CodeViewer {...props} path="a.txt" references={[]} />);
  expect(container.querySelectorAll(".cm-ref-line")).toHaveLength(0);
});
