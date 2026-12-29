import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

const PIN_COMMANDS: ReadonlySet<unknown> = new Set([
  "thread.pin",
  "thread.unpin",
  "thread.pin.reorder",
]);
const PIN_UPDATE_FIELDS: ReadonlySet<string> = new Set([
  "type",
  "commandId",
  "projectId",
  "pinned",
]);

/** Requests `pins:write` allows on its own. A project update qualifies only when it sets nothing but the pin. */
export function isPinOnlyRpc(method: string, payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null || !("type" in payload)) return false;
  if (method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) return PIN_COMMANDS.has(payload.type);
  return (
    method === WS_METHODS.projectsMutate &&
    payload.type === "project.update" &&
    "pinned" in payload &&
    typeof payload.pinned === "boolean" &&
    Object.entries(payload).every(
      ([key, value]) => value === undefined || PIN_UPDATE_FIELDS.has(key),
    )
  );
}
