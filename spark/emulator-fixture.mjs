import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const project="demo-second-brain-s1";
assert.equal(process.env.GCLOUD_PROJECT,project);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:18081");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19100");
const db="projects/"+project+"/databases/(default)/documents";
const root="http://127.0.0.1:18081/v1/"+db;
const read=file=>readFileSync(new URL(file,import.meta.url),"utf8").replaceAll("\r","").trimEnd();

async function google(sub) {
  const identity={sub,email:sub+"@example.invalid",email_verified:true};
  const postBody=new URLSearchParams({providerId:"google.com",id_token:JSON.stringify(identity)});
  const res=await fetch("http://127.0.0.1:19100/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo",{
    method:"POST",redirect:"error",headers:{"content-type":"application/json"},
    body:JSON.stringify({postBody:String(postBody),requestUri:"http://localhost",returnSecureToken:true})});
  const {idToken,localId,error}=await res.json();
  assert.ok(res.ok && idToken && localId,error?.message);
  return {token:idToken,uid:localId};
}

// Synthetic claim variants for the local rules emulator only.
function mock(uid,provider,verified,extra={}) {
  const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
  const now=Math.floor(Date.now()/1000);
  return encode({alg:"none",typ:"JWT"})+"."+encode({aud:project,iss:"https://securetoken.google.com/"+project,
    sub:uid,user_id:uid,iat:now,auth_time:now,exp:now+3600,email_verified:verified,
    firebase:{sign_in_provider:provider,...extra}})+".";
}
function wire(x) {
  if (x===null) return {nullValue:null};
  if (Array.isArray(x)) return {arrayValue:x.length ? {values:x.map(wire)} : {}};
  if (typeof x==="object") return {mapValue:{fields:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wire(v)]))}};
  if (typeof x==="number") return {integerValue:String(x)};
  return typeof x==="boolean" ? {booleanValue:x} : {stringValue:x};
}
async function request(token,path,status=200,method="GET",body) {
  const headers={"content-type":"application/json"};
  if (token) headers.authorization="Bearer "+token;
  const response=await fetch(root+path,{headers,method,redirect:"error",body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const data=await response.json();
  assert.equal(response.status,status,method+" "+path+" returned "+response.status+" "+(data.error?.message ?? ""));
  return data;
}
const put=(token,path,value,status)=>request(token,path,status,"PATCH",wire(value).mapValue);
const write=(path,value)=>({update:{name:db+path,...wire(value).mapValue}});
const commit=(token,writes,status)=>request(token,":commit",status,"POST",{writes});


export {db,read,google,mock,wire,request,put,write,commit};
