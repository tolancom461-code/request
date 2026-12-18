import type { ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Box, Button } from "@mui/material";
import CameraIcon from "@mui/icons-material/PhotoCameraOutlined";
import PhotoIcon from "@mui/icons-material/PhotoLibraryOutlined";
import { imageTypes, maxImageBytes } from "../sync-contract";

export function encodePhoto(image: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error("Cannot read photo"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.readAsDataURL(image);
  });
}

export function PhotoPicker({disabled, onSelect, setError}: {
  disabled:boolean; onSelect:(file: File)=>void; setError:(message: string|null)=>void;
}) {
  const {t} = useTranslation();
  const choosePhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    input.value = ""; // Allow picking the same file or retaking the shot.
    if (!imageTypes.includes(file.type) || !file.size || file.size > maxImageBytes) {
      setError(t("imageRules"));
      return;
    }
    onSelect(file);
    setError(null);
  };
  return (
    <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
      <Button component="label" variant="outlined" startIcon={<PhotoIcon />} disabled={disabled}>
        {t("choosePhoto")}
        <input aria-label={t("itemImage")} accept={imageTypes.join(",")} type="file"
          hidden disabled={disabled} onChange={choosePhoto} />
      </Button>
      <Button component="label" variant="outlined" startIcon={<CameraIcon />} disabled={disabled}
        sx={{ display: "none", "@media (any-pointer: coarse)": { display: "inline-flex" } }}>
        {t("takePhoto")}
        <input aria-label={t("takePhoto")} accept="image/*" capture="environment" type="file"
          hidden disabled={disabled} onChange={choosePhoto} />
      </Button>
    </Box>
  );
}
