import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { watchTimings, workspaceRequest } from "../operation-metrics";
import { OperationTimings } from "./operation-timings";

const submit = "/api/v1/requisitions/private-id/submit";
const init = {method:"POST", body:"private-body"};
function response(status = 200) {
  return new Response("original", {status, headers:{
    "Server-Timing": 'rom;dur=4.2, session;dur=1.1, db;dur=2.6;desc="3 calls", private;dur=40.0',
  }});
}
beforeEach(async () => { await i18n.changeLanguage("en"); });

it("measures the dedicated branch without exposing the URL, request, response or unexpected metrics", async () => {
  const reply = response();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(reply);
  render(<OperationTimings scope="" />);
  fireEvent.click(screen.getByText(/Performance in ms/));
  await act(async () => {
    expect(await workspaceRequest("",submit,init)).toBe(reply);
  });
  expect(await reply.text()).toBe("original");
  expect(screen.getByText("Submit")).toBeTruthy();
  expect(screen.getByText("4.2")).toBeTruthy();
  expect(screen.getByText("2.6")).toBeTruthy();
  expect(screen.getByText("3")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/private|40\.0|original/);
  fireEvent.click(screen.getByText("Clear measurements"));
  expect(screen.queryByText("Submit")).toBeNull();
});

it("keeps only 20 responses in the mounted workspace and ignores failed and irrelevant requests", async () => {
  const fetcher = vi.spyOn(globalThis,"fetch").mockResolvedValue(response());
  render(<OperationTimings scope="demo" />);
  await act(async () => {
    await workspaceRequest("other",submit,init);
    await workspaceRequest("demo","/api/v1/auth/me",{});
    fetcher.mockResolvedValueOnce(response(403));
    await workspaceRequest("demo",submit,init);
  });
  expect(screen.getByText(/Performance in ms/).textContent).toContain("(0)");
  await act(async () => {
    await workspaceRequest("demo","/api/v1/auth/csrf",{});
    for(let i=0;i<20;i++) await workspaceRequest("demo","/api/v1/operations/warehouse",init);
  });
  expect(screen.queryByText("CSRF")).toBeNull();
  expect(screen.getAllByText("Warehouse save")).toHaveLength(20);
});

it("ignores replies from a previous session and cannot turn a completed write into a retry", async () => {
  let release!: (value: Response) => void;
  const done = response();
  vi.spyOn(globalThis,"fetch").mockResolvedValue(done)
    .mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
  const record = vi.fn();
  const stop = watchTimings({scope:"a", record});
  const late = workspaceRequest("a",submit,init);
  stop();
  const next = watchTimings({scope:"a", record: () => { throw new Error("panel"); }});
  try {
    release(done);
    expect(await late).toBe(done);
    expect(record).not.toHaveBeenCalled();
    expect(await workspaceRequest("a",submit,init)).toBe(done);
  } finally { next(); }
});
