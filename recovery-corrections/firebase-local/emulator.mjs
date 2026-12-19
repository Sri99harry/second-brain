// Test entry point only. All workers share the same local Firestore emulator.
import {bindLocalCallables} from "./callables.mjs";
import {syntheticPorts} from "./local-ports.mjs";

export const {registerExport,getExport,requestGrant,source,inspectOperation,receipt,create,cancel}
  =bindLocalCallables(syntheticPorts);
