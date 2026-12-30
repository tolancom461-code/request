// Send only the rendition name. No signed query parameters or storage credentials.
export function itemFallback(src?:string|null) {
  if (!src) return;
  try {
    const path=new URL(src,location.origin).pathname;
    const match=path.match(/\/items\/([a-f0-9-]{36})\/webp-v[12]\/([a-z0-9.-]+\.webp)$/i);
    if (match) return "/api/v1/display/item/"+match[1]+"/"+match[2];
  } catch { /* A local preview need not have a remote counterpart. */ }
}

export function retryImage(img:HTMLImageElement, fallback?:string) {
  const next=fallback?.startsWith("/api/") && !navigator.onLine ? undefined : fallback;
  if (next && img.getAttribute("src")!==next) img.src=next;
  else img.hidden=true;
}

export const logoFallback=(branchId:string)=>"/api/v1/display/logo/"+encodeURIComponent(branchId);
