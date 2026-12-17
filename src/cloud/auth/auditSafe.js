// Best-effort session peek used only for audit logging (never for authorization).

import { readSession } from "./session.js";

export async function safeAuditUser(request) {
  try {
    const session = await readSession(request);
    return session?.user || null;
  } catch {
    return null;
  }
}
