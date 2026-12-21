import type { ExtSession, HostIntegration } from "../../src/integrations";
import {
  COMPOSER_REFUSAL, hasPiBtw, HIDDEN_NOTICES, PENDING_KEY, RESET_ENTRY, STOP_COMMAND, THREAD_ENTRY, type PendingQuestion,
} from "./profile";

/**
 * Host side of the pi-btw integration. It runs the panel's commands in pi and
 * keeps the notices of those commands out of VS Code notifications, because
 * the panel shows them. It also tells the panel which side questions pi still works on.
 */
export const btwHost: HostIntegration = {
  id: "pi-btw",
  matches: hasPiBtw,
  piExtension: "integrations/pi-btw.mjs",
  entryTypes: [THREAD_ENTRY, RESET_ENTRY],
  create(api) {
    /** Panel commands that pi has not answered yet. */
    let pending = 0;
    /** Unfinished side questions of each process, from `pi.ts`. */
    const unanswered = new Map<ExtSession, PendingQuestion[]>();
    const send = (s: ExtSession) => api.emit(s, { op: "pending", list: unanswered.get(s) ?? [] });
    return {
      onStatus(s, key, text) {
        if (key !== PENDING_KEY) return false;
        try {
          if (text) unanswered.set(s, JSON.parse(text));
          else unanswered.delete(s);
        } catch {}
        send(s);
        return true;
      },
      onShown: send,
      onExit(s) {
        unanswered.delete(s);
        send(s);
      },
      filterNotice: (message) => pending > 0 || HIDDEN_NOTICES.test(message) || COMPOSER_REFUSAL.test(message),
      async onMessage(m) {
        if (m?.op === "badge") {
          api.setBadge(m.count ?? 0, m.count ? `${m.count} side-thread message${m.count === 1 ? "" : "s"}` : undefined);
          return;
        }
        if (m?.op === "stop") {
          pending++;
          try {
            await api.prompt(`/${STOP_COMMAND} ${m.id ?? ""}`.trim());
          } finally {
            setTimeout(() => pending--, 250);
          }
          return;
        }
        if (m?.op !== "prompt") return;
        // Extension commands run to completion before pi responds, so the response marks
        // the end of the side request (pi-btw resolves only when its side answer is ready).
        pending++;
        try {
          const res = await api.prompt(String(m.text));
          api.post({ op: "done", requestId: m.requestId, disposition: res?.disposition });
        } catch (err: any) {
          api.post({ op: "done", requestId: m.requestId, error: err?.message ?? String(err) });
        } finally {
          // Late notices from the same command can trail the response slightly.
          setTimeout(() => pending--, 250);
        }
      },
    };
  },
};
