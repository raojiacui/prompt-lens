export const ticketCategories = ["error", "refund", "other"] as const;
export const ticketStatuses = ["pending", "processing", "completed"] as const;
export type TicketCategory = typeof ticketCategories[number];
export type TicketStatus = typeof ticketStatuses[number];
export const categoryLabels = { error: ["使用报错", "Usage error"], refund: ["退款问题", "Refund"], other: ["其他问题", "Other"] };
export const statusLabels = { pending: ["待处理", "Pending"], processing: ["处理中", "Processing"], completed: ["已完成", "Completed"] };
export type Ticket = { id: string; userId: string; email?: string; name?: string; category: TicketCategory; status: TicketStatus; subject: string; orderId: string | null; taskId: string | null; refundId: string | null; snapshot: Record<string, unknown>; createdAt: string; updatedAt: string; unread: boolean };
export type TicketMessage = { id: string; authorRole: "customer" | "admin" | "system"; body: string; createdAt: string; attachments: { id: string; mime: string }[] };
export type TicketDetail = { ticket: Ticket; messages: TicketMessage[]; refund: { id: string; state: string; reason: string; contact?: string } | null; order: { id: string; packageName: string; status: string; amountCents: number; currency: string } | null };
export const SCREENSHOT_MAX_BYTES = 3 * 1024 * 1024;

export function screenshotMime(bytes: Uint8Array) {
  if (bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0,4)).toString() === "RIFF" && Buffer.from(bytes.subarray(8,12)).toString() === "WEBP") return "image/webp";
  return null;
}
