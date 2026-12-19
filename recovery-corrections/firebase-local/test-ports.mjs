import {createPrivateKey,createPublicKey,sign} from "node:crypto";
import {readFileSync} from "node:fs";
import {initializeApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {requireEmulators,projectId} from "./local-ports.mjs";

function requireTest() {
  requireEmulators();
  if (process.env.NODE_ENV!=="test") throw Error("Isolated test runner required");
}

// Test authorities only. Neither keys nor approvals come from a callable.
export function syntheticPorts() {
  requireTest();
  const [claims,history]=JSON.parse(process.env.SB_F2_TEST_KEYS).map(data=>{
    const key=createPrivateKey({key:Buffer.from(data,"base64"),format:"der",type:"pkcs8"});
    const publicKey=createPublicKey(key).toCryptoKey({name:"ECDSA",namedCurve:"P-256"},true,["verify"]);
    const raw=bytes=>{
      requireTest();
      return sign("sha256",bytes,{key,dsaEncoding:"ieee-p1363"});
    };
    return {publicKey,raw,attest:statement=>raw(Buffer.from(canonicalJSON(statement))).toString("hex")};
  });
  // Workers receive only the public pins for the two independent issuers.
  const [coverageKey,retirementKey]=JSON.parse(readFileSync(process.env.SB_F3_PUBLIC_PINS,"utf8"))
    .map(key=>createPublicKey(key).toCryptoKey({name:"ECDSA",namedCurve:"P-256"},true,["verify"]));
  const db=getFirestore(initializeApp({projectId},"local-f2"));
  return {db,issuer:"synthetic-f2",now:Date.now,publicKey:claims.publicKey,
    historyKey:history.publicKey,retirementKey,coverageKey,
    readAttestation:history.attest,signMessage:claims.raw};
}
