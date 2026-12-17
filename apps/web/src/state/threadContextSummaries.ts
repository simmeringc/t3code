import { createThreadContextSummaryEnvironmentAtoms } from "@t3tools/client-runtime/state/thread-context-summaries";
import { connectionAtomRuntime } from "../connection/runtime";

export const threadContextSummariesEnvironment =
  createThreadContextSummaryEnvironmentAtoms(connectionAtomRuntime);
