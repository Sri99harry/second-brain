import {generateKeyPairSync} from "node:crypto";
import {spawnSync} from "node:child_process";

// Ephemeral test keys shared across emulator workers for this run only.
const keys=Array.from({length:3},()=>generateKeyPairSync("ec",{namedCurve:"P-256"})
  .privateKey.export({type:"pkcs8",format:"der"}).toString("base64"));
const run=spawnSync('firebase emulators:exec --config firebase.json --project demo-second-brain-f2 '+
  '--only auth,firestore,functions "node --test verify-callables.mjs"',{
  shell:true,stdio:"inherit",env:{...process.env,SB_F2_TEST_KEYS:JSON.stringify(keys),
    METADATA_SERVER_DETECTION:"none",FIREBASE_CLI_DISABLE_USAGE:"true",NO_UPDATE_NOTIFIER:"1"}
});
if (run.error) throw run.error;
process.exitCode=run.status ?? 1;
