import { reconcileBackground } from "./background-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { pageClient } from "./data-pages";
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { CacheProvider } from "@emotion/react";
import { CssBaseline, ThemeProvider } from "@mui/material";
import "./i18n";
import "./styles.css";
import { InstallBanner } from "./components/install-banner";
import { App } from "./App";
import i18n from "./i18n";
import { brandTitle } from "./brand";
import { createVerdantTheme, getEmotionCache, localeMetadata, resolveLocale, type SupportedLocale } from "./theme";

import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/noto-kufi-arabic/arabic-400.css";
import "@fontsource/noto-kufi-arabic/arabic-500.css";
import "@fontsource/noto-kufi-arabic/arabic-700.css";
import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import "@fontsource/noto-nastaliq-urdu/arabic-500.css";
import "@fontsource/noto-nastaliq-urdu/arabic-700.css";

function ProductionRoot() {
  const [locale, setLocale] = useState<SupportedLocale>(() => resolveLocale(i18n.language));
  const metadata = localeMetadata[locale];
  const theme = useMemo(() => createVerdantTheme(locale), [locale]);

  useEffect(() => {
    const onLanguageChanged = (language: string) => setLocale(resolveLocale(language));
    i18n.on("languageChanged", onLanguageChanged);
    return () => i18n.off("languageChanged", onLanguageChanged);
  }, []);

  useEffect(() => {
    document.documentElement.lang = metadata.lang;
    document.documentElement.dir = metadata.direction;
    document.documentElement.dataset.locale = locale;
    document.title = brandTitle(locale);
    document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.setAttribute("href", locale === "ar" ? "/manifest-ar.webmanifest" : "/manifest.webmanifest");
  }, [locale, metadata.direction, metadata.lang]);

  return (
    <CacheProvider value={getEmotionCache(metadata.direction)}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <InstallBanner />
        <QueryClientProvider client={pageClient}><App /></QueryClientProvider>
      </ThemeProvider>
    </CacheProvider>
  );
}

void reconcileBackground().catch(() => undefined).finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ProductionRoot />
    </StrictMode>,
  );
});
