import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { SettingsPage } from "./SettingsPage";
import * as apiModule from "@/lib/api";

vi.mock("./AIModels", () => ({ AIModels: () => null }));
vi.mock("./UsageSettings", () => ({ UsageSettings: () => null }));

it("saves the selected notification level and restores it on reopening Settings", async () => {
  let config = { log_toast_level: "error", senpai_weekly_day: 7 };
  const api = vi.spyOn(apiModule, "api").mockImplementation(async (_path, method, body) => {
    if (method === "POST") config = { ...config, ...(body as object) };
    return config;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = () => <QueryClientProvider client={client}><SettingsPage /></QueryClientProvider>;
  try {
    const view = render(page());
    const select = await screen.findByLabelText("Show server logs in toasts");
    expect(select).toHaveValue("error");
    expect([...select.querySelectorAll("option")].map((o) => o.value)).toEqual(["none", "error", "warning", "info"]);
    fireEvent.change(select, { target: { value: "none" } });
    fireEvent.click(screen.getByRole("button", { name: "Save notifications" }));
    await screen.findByText("Notification settings saved.");
    expect(api).toHaveBeenCalledWith("/config", "POST", { log_toast_level: "none" });
    expect(client.getQueryData(["api", "/config"])).toMatchObject({ log_toast_level: "none" });
    view.unmount();
    client.clear();
    render(page());
    await waitFor(() => expect(screen.getByLabelText("Show server logs in toasts")).toHaveValue("none"));
  } finally {
    api.mockRestore();
    client.clear();
  }
});
