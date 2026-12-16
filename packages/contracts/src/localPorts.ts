import * as Schema from "effect/Schema";
import { PositiveInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const LocalTcpProtocol = Schema.Literals(["http", "https", "tcp"]);
export type LocalTcpProtocol = typeof LocalTcpProtocol.Type;

export const LocalTcpPort = Schema.Int.check(Schema.isGreaterThan(0)).check(
  Schema.isLessThan(65536),
);
export type LocalTcpPort = typeof LocalTcpPort.Type;

export const LocalTcpListener = Schema.Struct({
  host: TrimmedNonEmptyString,
  bindAddress: TrimmedNonEmptyString,
  port: LocalTcpPort,
  protocol: LocalTcpProtocol,
  url: Schema.NullOr(TrimmedNonEmptyString),
  pid: PositiveInt,
  processName: Schema.NullOr(TrimmedNonEmptyString),
  startedAt: TrimmedNonEmptyString,
  cwd: Schema.NullOr(TrimmedNonEmptyString),
  projectId: Schema.NullOr(ProjectId),
  projectName: Schema.NullOr(TrimmedNonEmptyString),
  checkoutRoot: Schema.NullOr(TrimmedNonEmptyString),
  threadId: Schema.NullOr(ThreadId),
  stoppable: Schema.Boolean,
  portCountForPid: PositiveInt,
});
export type LocalTcpListener = typeof LocalTcpListener.Type;

export const LocalTcpPortsSnapshot = Schema.Struct({
  listeners: Schema.Array(LocalTcpListener),
  scannedAt: Schema.String,
  supported: Schema.Boolean,
});
export type LocalTcpPortsSnapshot = typeof LocalTcpPortsSnapshot.Type;

export const LocalTcpStopInput = Schema.Struct({
  pid: PositiveInt,
  port: LocalTcpPort,
  startedAt: TrimmedNonEmptyString,
  processName: TrimmedNonEmptyString,
  force: Schema.optionalKey(Schema.Boolean),
});
export type LocalTcpStopInput = typeof LocalTcpStopInput.Type;

export const LocalTcpStopResult = Schema.Struct({
  status: Schema.Literals(["stopped", "already-exited", "still-alive"]),
  freedPorts: Schema.Array(LocalTcpPort),
  remainingPorts: Schema.Array(LocalTcpPort),
});
export type LocalTcpStopResult = typeof LocalTcpStopResult.Type;

export class LocalTcpPortsError extends Schema.TaggedError<LocalTcpPortsError>()(
  "LocalTcpPortsError",
  {
    reason: Schema.Literals(["unsupported", "scan-failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.reason === "unsupported"
      ? "Local TCP port discovery is unavailable on this host."
      : "Could not scan local TCP ports.";
  }
}

export class LocalTcpStopError extends Schema.TaggedError<LocalTcpStopError>()(
  "LocalTcpStopError",
  {
    reason: Schema.Literals([
      "not-found",
      "pid-reused",
      "protected-process",
      "permission-denied",
      "unsupported",
      "signal-failed",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    switch (this.reason) {
      case "not-found":
        return "The process is no longer listening on this port.";
      case "pid-reused":
        return "The process identity changed. Refresh the port list.";
      case "protected-process":
        return "This process is protected.";
      case "permission-denied":
        return "You do not have permission to stop this process.";
      case "unsupported":
        return "Stopping local processes is unavailable on this host.";
      case "signal-failed":
        return "Could not verify or stop the process.";
    }
  }
}
