import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import { localPhotoBlob } from "../branch-cache";

export function CatalogImage({ item, alt = "", loading }: {
  alt?: string;
  loading?: "eager" | "lazy";
  item: {localImage?:string; imageUrl:string|null};
}) {
  const [workerFailed, setWorkerFailed] = useState(false);
  const [remoteFailed, setRemoteFailed] = useState(false);
  const [blobFailed, setBlobFailed] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string>();
  const local = item.localImage;
  const remote = item.imageUrl !== local ? item.imageUrl : null;
  const controlled = !!navigator.serviceWorker?.controller;
  const direct = !!local && (!controlled || workerFailed) && !blobFailed;
  useEffect(() => {
    if (!local || !direct) return;
    let disposed = false;
    let url: string | undefined;
    void localPhotoBlob(local).then(blob => {
      if (!disposed && blob) {
        url = URL.createObjectURL(blob);
        setBlobUrl(url);
      }
    }).catch(() => undefined);
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [local, direct]);
  const src = controlled && local && !workerFailed ? local :
    direct && blobUrl ? blobUrl : remoteFailed ? null : remote;
  if (!src) {
    return (
      <Box sx={{ alignItems: "center", bgcolor: "action.hover", display: "flex", height: "100%", justifyContent: "center", width: "100%" }}>
        <CategoryOutlinedIcon color="disabled" sx={{ fontSize: 64 }} />
      </Box>
    );
  }
  return (
    <Box
      alt={alt}
      component="img"
      loading={loading ?? (alt ? "eager" : "lazy")}
      onError={() => {
        if (src === local) setWorkerFailed(true);
        else if (src === blobUrl) setBlobFailed(true);
        else setRemoteFailed(true);
      }}
      src={src}
      sx={{ display: "block", height: "100%", objectFit: "contain", width: "100%" }}
    />
  );
}
