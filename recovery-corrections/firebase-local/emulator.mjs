// Test entry point only. Each emulator worker has an independent in-memory
// synthetic account. Never seed approval from a request.
import {bindLocalCallables} from "./callables.mjs";

async function syntheticPorts() {
  const {registryFixture}=await import("../synthetic-registry.mjs");
  return (await registryFixture()).ports;
}
export const {registerExport,getExport,requestGrant,source,inspectOperation,receipt,create,cancel}
  =bindLocalCallables(syntheticPorts);
