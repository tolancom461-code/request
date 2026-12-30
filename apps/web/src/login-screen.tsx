import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Box, Card, CardContent, Chip, Container, IconButton, TextField, Typography } from "@mui/material";
import LanguageOutlinedIcon from "@mui/icons-material/LanguageOutlined";
import { BusyButton } from "./components/foundation";
import { LanguageMenu } from "./language-menu";

export function LoginScreen({ error, busy, onSubmit }: { error: string | null; busy: boolean; onSubmit: (username: string, password: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [languageAnchor, setLanguageAnchor] = useState<HTMLElement | null>(null);
  const [validationError, setValidationError] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const username = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");
    if (!username || !password) {
      setValidationError(true);
      return;
    }
    setValidationError(false);
    void onSubmit(username, password);
  };

  return (
    <Box component="main" sx={{ alignItems: "center", background: "linear-gradient(135deg, #EAF6F0 0%, #F7FAF8 58%, #FFF8E5 100%)", display: "flex", justifyContent: "center", maxWidth: "100%", minHeight: "calc(100vh - var(--install-height, 0px))", overflowX: "hidden", p: { xs: 2, sm: 3 } }}>
      <Container maxWidth="lg" sx={{ p: "0 !important" }}>
      <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { lg: "minmax(0, 1.1fr) minmax(380px, .9fr)" }, minWidth: 0, width: "100%" }}>
        <Box sx={{ alignSelf: "center", p: { xs: 1, md: 4 } }}>
          <Chip color="secondary" label={t("brandShortName")} sx={{ fontWeight: 800 }} />
          <Typography component="h1" variant="h2" sx={{ color: "primary.dark", maxWidth: "100%", mt: 2, overflowWrap: "anywhere" }}>{t("title")}</Typography>
        </Box>
        <Card component="section" sx={{ alignSelf: "center" }}>
          <CardContent sx={{ p: { xs: 3, sm: 4 } }}>
            <Box sx={{ alignItems: "center", display: "flex", justifyContent: "space-between", mb: 3 }}>
              <Box>
                <Typography component="h2" variant="h5">{t("loginTitle")}</Typography>
              </Box>
              <IconButton aria-label={t("language")} color="primary" onClick={(event) => setLanguageAnchor(event.currentTarget)}><LanguageOutlinedIcon /></IconButton>
            </Box>
            {(validationError || error) && <Alert severity="error" role="alert" sx={{ mb: 2 }}>{validationError ? t("loginRequiredFields") : error}</Alert>}
            <Box component="form" noValidate onSubmit={submit} sx={{ display: "grid", gap: 2 }}>
              <TextField autoComplete="username" autoFocus disabled={busy} id="login-username" label={t("username")} name="username" required />
              <TextField autoComplete="current-password" disabled={busy} id="login-password" label={t("password")} name="password" required type="password" />
              <BusyButton busy={busy} fullWidth type="submit" variant="contained">{busy ? t("signingIn") : t("signIn")}</BusyButton>
            </Box>
          </CardContent>
        </Card>
      </Box>
      </Container>
      <LanguageMenu anchor={languageAnchor} onClose={() => setLanguageAnchor(null)} />
    </Box>
  );
}
