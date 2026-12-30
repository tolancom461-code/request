import { Menu, MenuItem } from "@mui/material";
import { useTranslation } from "react-i18next";
import { resolveLocale } from "./theme";

export function LanguageMenu({ anchor, onClose }: { anchor: HTMLElement | null; onClose: () => void }) {
  const { i18n, t } = useTranslation();
  const active = resolveLocale(i18n.language);
  return (
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={onClose}>
      {(["ar", "en", "ur"] as const).map((locale) => (
        <MenuItem key={locale} selected={locale === active} onClick={() => { void i18n.changeLanguage(locale); onClose(); }}>
          {locale.toUpperCase()}
        </MenuItem>
      ))}
    </Menu>
  );
}
