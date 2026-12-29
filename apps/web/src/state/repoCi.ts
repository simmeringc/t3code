import { createRepoCiEnvironmentAtoms } from "@t3tools/client-runtime/state/repo-ci";
import { connectionAtomRuntime } from "../connection/runtime";

export const repoCiEnvironment = createRepoCiEnvironmentAtoms(connectionAtomRuntime);
