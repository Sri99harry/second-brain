// Test entry point only. All workers share the same local Firestore emulator.
import {bindLocalCallables} from "./callables.mjs";
import {syntheticPorts} from "./test-ports.mjs";

export const {registerExport,getExport,requestGrant,source,inspectOperation,receipt,create,cancel,
  beginRecovery,settleRecovery}
  =bindLocalCallables(syntheticPorts);
