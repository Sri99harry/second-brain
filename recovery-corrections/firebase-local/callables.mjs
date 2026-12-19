import {initializeApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {onCall,HttpsError} from "firebase-functions/v2/https";
import {backendFields} from "../backend-contracts.mjs";
import {parseFirebaseRequest} from "./settlement.mjs";
import {bindFirestoreRegistry} from "./firestore-registry.mjs";
import {projectId,requireEmulators} from "./local-ports.mjs";

let verifier;
async function verifiedOwner(auth) {
  try { requireEmulators(); }
  catch { throw new HttpsError("failed-precondition","Local emulators required."); }
  if (backendFields.segment(auth?.uid) && auth.rawToken) {
    try {
      // The Functions emulator can populate auth from a decoded token alone.
      // Check project, subject and current user status with the Auth emulator.
      verifier ??= getAuth(initializeApp({projectId},"second-brain-f2"));
      const token=await verifier.verifyIdToken(auth.rawToken,true);
      const provider=token.firebase?.sign_in_provider;
      if (token.uid===auth.uid && token.sub===auth.uid && !token.firebase?.tenant &&
          provider && provider!=="anonymous") return auth.uid;
    } catch {
      // Never forward token details or account lookup failures.
    }
  }
  throw new HttpsError("unauthenticated","Owner authentication required.");
}

export function bindLocalCallables(loadPorts) {
  let registry;
  function endpoint(name) {
    return onCall({cors:false},async ({auth,data})=>{
      const uid=await verifiedOwner(auth);
      const request={auth:{uid},data};
      try {
        parseFirebaseRequest(name,request);
      } catch {
        throw new HttpsError("invalid-argument","Invalid request.");
      }
      try {
        // The registry treats settlement input as an untrusted comparison.
        registry ??= Promise.resolve(loadPorts()).then(bindFirestoreRegistry);
        return await (await registry)[name](request);
      } catch {
        throw new HttpsError("permission-denied","Operation unavailable.");
      }
    });
  }
  return Object.freeze({
    registerExport:endpoint("registerExport"), getExport:endpoint("getExport"),
    requestGrant:endpoint("requestGrant"), source:endpoint("source"),
    inspectOperation:endpoint("inspectOperation"), receipt:endpoint("receipt"),
    beginRecovery:endpoint("beginRecovery"), settleRecovery:endpoint("settleRecovery"),
    create:endpoint("create"), cancel:endpoint("cancel")
  });
}
