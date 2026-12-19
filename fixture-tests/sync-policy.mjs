import {watchCompatibility} from "../js/version-check.js";

// Only for isolated sync fixtures without a Firestore policy subscription.
export function fixturePolicy(uid) {
  let grant;
  watchCompatibility({
    uid, listen(next) {
      next({exists:()=>true,data:()=>({minClientVersion:78,minProtocolVersion:2}),
        metadata:{fromCache:false,hasPendingWrites:false}});
      return ()=>{};
    },
    start:value=>{ grant=value; }, pause:()=>{}, report:()=>{}
  });
  return grant;
}
