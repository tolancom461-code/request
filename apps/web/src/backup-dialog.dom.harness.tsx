import { describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import i18n from "./i18n";
import { BackupDialog } from "./backup-dialog";

describe("Backup dialog without an external folder API", () => {
  test("offers manual export, explains manual removal and blocks empty backups",async () => {
    await i18n.changeLanguage("ar");
    const branch = "10000000-0000-4000-8000-000000000001";
    render(<I18nextProvider i18n={i18n}><BackupDialog actor="user" scope={"pos:user:"+branch}
      branch={branch} cart open show={vi.fn()} live /></I18nextProvider>);
    expect(await screen.findByText(/احذفها بنفسك/)).toBeTruthy();
    expect(screen.queryByRole("button",{name:i18n.t("backupAuto")})).toBeNull();
    expect(screen.getByRole("button",{name:i18n.t("backupManual")}).hasAttribute("disabled")).toBe(true);
  });
});
