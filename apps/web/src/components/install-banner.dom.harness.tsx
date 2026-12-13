import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import i18n from "../i18n";
import { InstallBanner } from "./install-banner";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  Reflect.deleteProperty(navigator, "getInstalledRelatedApps");
  Reflect.deleteProperty(navigator, "standalone");
});
test("dismissal keeps the banner; installation hides it until the device reports removal", async () => {
  const query = vi.fn().mockResolvedValue([]);
  Object.defineProperty(navigator, "getInstalledRelatedApps", { configurable: true, value: query });
  render(<InstallBanner />);
  const button = await screen.findByRole("button", { name: /Install ROM/ });
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt, userChoice: Promise.resolve({ outcome: "dismissed" })
  });
  fireEvent(window, event);
  expect(event.defaultPrevented).toBe(true);
  await act(async () => fireEvent.click(button));
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button")).toBe(button);
  query.mockResolvedValue([{ platform: "webapp" }]);
  fireEvent(window, new Event("appinstalled"));
  expect(screen.queryByRole("button")).toBeNull();
  await act(async () => fireEvent(window, new Event("focus")));
  expect(screen.queryByRole("button")).toBeNull();
  query.mockResolvedValue([]);
  fireEvent(window, new Event("focus"));
  await screen.findByRole("button", { name: /Install ROM/ });
});
test("Apple browser shows instructions and never treats opening them as installation", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  render(<InstallBanner />);
  fireEvent.click(await screen.findByRole("button"));
  expect(screen.getByRole("dialog").textContent).toContain("Add to Home Screen");
  fireEvent.click(screen.getByRole("button", { name: i18n.t("close") }));
  expect(screen.getByRole("button").textContent).toContain("Install ROM");
});
test("Apple standalone launch never shows an install prompt", async () => {
  Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
  render(<InstallBanner />);
  fireEvent(window, new Event("beforeinstallprompt"));
  await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
});
