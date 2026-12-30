import { Switch, Tooltip, FormControlLabel } from "@mui/material";
import { useTranslation } from "react-i18next";

export function DailySwitch({ daily, change }: { daily: boolean; change: (daily: boolean) => void }) {
  const { t } = useTranslation();
  const label = t(daily ? "operationsDaily" : "operationsMonthly");
  return (
    <Tooltip title={label} arrow>
      <FormControlLabel
        sx={{ m: 0 }}
        label={label}
        control={
          <Switch
            checked={daily}
            slotProps={{ input: { "aria-label": t("chef_dailySwitch"), role: "switch" } }}
            onChange={(_, on) => change(on)}
          />
        }
      />
    </Tooltip>
  );
}
// Retain the choice only while navigating between the two review screens.
export const orderKind = new Map<string, boolean>();
