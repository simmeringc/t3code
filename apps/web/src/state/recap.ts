import { createRecapEnvironmentAtoms } from "@t3tools/client-runtime/state/recap";

import { connectionAtomRuntime } from "../connection/runtime";

export const recapEnvironment = createRecapEnvironmentAtoms(connectionAtomRuntime);
