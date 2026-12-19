import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {backendFields} from "../backend-contracts.mjs";

const {bounded,exact,recordId}=backendFields;
function check(ok) {
  if (!ok) throw Error("Invalid protected Firestore record");
}

// Only protected records use the canonical envelope. User records stay at
// their original paths, in their original Firestore shape.
export function encode(value) {
  bounded(value);
  return {body:canonicalJSON(value)};
}
export function decode(doc) {
  check(doc.exists);
  const data=doc.data();
  exact(data,["body"]);
  const value=JSON.parse(data.body);
  check(encode(value).body===data.body);
  return value;
}
export const read=async(tx,ref)=>decode(await tx.get(ref));
export const optional=async(tx,ref)=>{
  const doc=await tx.get(ref);
  return doc.exists ? decode(doc) : null;
};
export function image(doc) {
  const value=doc.data();
  check(recordId(doc.id) && value.id===doc.id);
  bounded(value);
  return value;
}
