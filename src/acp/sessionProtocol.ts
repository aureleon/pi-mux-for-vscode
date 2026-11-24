import type { AcpBackend } from "./config";

export interface AcpImage {
  type: "image";
  mimeType: string;
  data: string;
}

export const MAX_IMAGES = 16;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_TOTAL = 16 * 1024 * 1024;
export const ACP_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function acpImageError(mimeType: string | undefined, bytes: number, total: number): string | undefined {
  if (!mimeType || !ACP_IMAGE_TYPES.has(mimeType)) return "Use a PNG, JPEG, GIF, or WebP image.";
  if (bytes > MAX_IMAGE_BYTES) return "Use an image no larger than 8 MiB.";
  if (total + bytes > MAX_IMAGE_TOTAL) return "Keep all images in one message at or below 16 MiB.";
}

export interface AcpConfigChoice {
  id: string;
  category?: string;
  name: string;
  value: string;
  options: { value: string; label: string; description?: string }[];
}

export interface AcpComposer {
  images: boolean;
  model?: string;
  effort?: string;
  config: boolean;
  usage?: number;
  compact: boolean;
  commands: { name: string; description?: string }[];
  canTitle: boolean;
}

export type AcpInput =
  | { type: "ready" | "abort" | "restart" | "acp_close" }
  | { type: "prompt"; text: string; images?: AcpImage[] }
  | { type: "acpCompact" | "acpTitleRequest" }
  | { type: "acpSetConfig"; id: string; value: string }
  | { type: "rename"; name: string }
  | { type: "permissionAnswer"; id: string; option?: string };

export interface PermissionRequest {
  title: string;
  detail?: string;
  options: { label: string; description: string; id: string }[];
}

export type AcpOutput =
  | { type: "acpBackend"; acpBackend: AcpBackend }
  | { type: "acpComposer"; capabilities: AcpComposer; choices: AcpConfigChoice[] }
  | { type: "acpOperation"; message: string }
  | { type: "permission"; id: string; request: PermissionRequest }
  | { type: "permissionClosed"; id: string }
  | { type: "acpTitle"; title: string; busy: boolean }
  | { type: "acpStatus"; ready: boolean; error?: string; details?: string; startupFailed?: boolean; recoverable?: boolean; canRestoreContext?: boolean }
  | { type: "starting" }
  | { type: "init"; cwd: string; messages: unknown[]; state: { sessionName: string; isStreaming: boolean } }
  | { type: "state"; state: { sessionName: string } }
  | { type: "event"; event: { type: string } }
  | { type: "restoreQueue"; text: string; images?: AcpImage[] }
  | { type: "error"; message: string };
