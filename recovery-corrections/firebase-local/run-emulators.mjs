import {generateKeyPairSync,randomUUID} from "node:crypto";
import {spawnSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Ephemeral test keys shared across emulator workers for this run only.
const keys=Array.from({length:2},()=>generateKeyPairSync("ec",{namedCurve:"P-256"})
  .privateKey.export({type:"pkcs8",format:"der"}).toString("base64"));
const selection=process.argv.includes("--host") ? "--test-name-pattern=F5" : "";
const run=spawnSync('firebase emulators:exec --config firebase.json --project demo-second-brain-f2 '+
  '--only auth,firestore,functions "node --test '+selection+' verify-callables.mjs"',{
  shell:true,stdio:"inherit",env:{...process.env,NODE_ENV:"test",SB_F2_TEST_KEYS:JSON.stringify(keys),
    SB_F3_PUBLIC_PINS:join(tmpdir(),"sb-f3-"+randomUUID()+".json"),
    METADATA_SERVER_DETECTION:"none",FIREBASE_CLI_DISABLE_USAGE:"true",NO_UPDATE_NOTIFIER:"1"}
});
if (run.error) throw run.error;
process.exitCode=run.status ?? 1;
