// The complete supplier code stays in the API, exports and saved documents.
export function supplierDisplayCode(code: string) {
  return /^HIST-SUP-[a-f0-9]{24}$/i.test(code) ? "SUP-" + code.slice(-8).toUpperCase() : code;
}

export function requestReason(entry: { actorType: string; toStatus: string; reason: string | null }, t: (key: string) => string) {
  return entry.actorType === "system" && entry.toStatus === "sent_to_warehouse"
    && entry.reason === "manager_approval_auto_handoff"
    ? t("automaticWarehouseHandoff") : entry.reason;
}
