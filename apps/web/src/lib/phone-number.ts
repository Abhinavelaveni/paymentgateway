export function last10(phone?: string) {
  return String(phone || "").replace(/\D/g, "").slice(-10);
}
