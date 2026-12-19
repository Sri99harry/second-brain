import test from "node:test";
import assert from "node:assert/strict";
import {bindKmsSigning} from "./kms-signing.mjs";
import {verifySignature} from "./registry-evidence.mjs";
import {canonicalJSON,createBackup,emptyPending,sha256} from "../backup-corrections/backup-format.mjs";
import {bindSourceProvenance} from "./recovery-source.mjs";
import {bindAttemptProvenance} from "./recovery-attempt.mjs";

// Fixed synthetic responses for the public example in RFC 7515 Appendix A.3.
// No private key, key generation, cloud SDK or network is needed here.
const publicKey=await crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",
  x:"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",y:"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"},
  {name:"ECDSA",namedCurve:"P-256"},true,["verify"]);
const issuer="kms-test",uid="owner",operationId="op",id="film-007",at="2026-12-01T00:00:00Z";
const node={id,type:"movie",title:"Test",content:"",tags:[],links:[],meta:{},createdAt:at,updatedAt:at,rev:1};
const data={nodes:[node],deletionMarkers:[],revisionHighWater:1,pending:{...emptyPending(),pendingUpsertIds:[]}};
const file=await createBackup({backupId:"archive",exportedAt:at,accountScope:uid,
  scope:"account",markerCoverage:"complete",syncState:"settled",data});
const sourceDigest=file.integrity.digest,storageGeneration=4;
const grant={uid,operationId,sourceDigest,storageGeneration,active:true,policy:"additions-only",candidateIds:[id]};
const flags={uid,atomic:true,fromCache:false,hasPendingWrites:false,durableMarkerCoverage:"complete"};
const snapshot={...flags,nodesComplete:true,backupId:"archive",exportedAt:at,data};
const attempt={...flags,operationId,sourceDigest,storageGeneration,attemptId:"try-1",id,contentDigest:await sha256(node),
  closed:true,immutable:true,lateCommitFenced:true,result:"created",before:{node:null,marker:null},after:{node,marker:null}};
const readServerEvidence=async()=>({uid,grant,snapshot,attempt});
const source=await bindSourceProvenance({issuer,readServerEvidence})(operationId,file);
const receipt=await bindAttemptProvenance({issuer,uid,operationId,sourceDigest,storageGeneration,
  backupInput:file,readServerEvidence})(attempt.attemptId);
const bytes=claim=>Buffer.from(canonicalJSON(claim));

const keyVersion="projects/demo-second-brain/locations/us-central1/keyRings/test/cryptoKeys/claims/cryptoKeyVersions/3";
const approval={approved:true,issuer,keyVersion,algorithm:"EC_SIGN_P256_SHA256",protectionLevel:"HSM",
  publicKeySha256:"2bd1bb0c44a897c30a7aa0991cde38d8062fe441de50da0f46825344f602e827",issuedAt:10,expiresAt:20};
const vectors=[
  {claim:source,digest:"7404fe029e779d4be36b068c0732de9c1f5469c26c2b0ddea8a9e933989be42f",
    digestCrc:1583291305,signatureCrc:650663328,
    der:"3045022100f2f10dc6f4462d7975f925e10ffce36f8c7813bb698af41723530c570f5aaa07022044df91f95cfc6c0271f6f4d9bfe2e008c15ea9ce5968a59a91b45a6cdf166392"},
  {claim:receipt,digest:"c5aaefd899b25fade99f62411e9b023c2976e67d4ae8e7b929150370f31be3df",
    digestCrc:453726441,signatureCrc:"3456658733",
    der:"3043021f0dd7e97f3727e2002933848373be26ffe90da7523f535093287af78496ae7b02202baa2114b2bb7c1bf6a90c8278ebddd551348482566108d0e5b27e6c15918f82"}
];
function response(vector=vectors[0]) {
  return {name:keyVersion,protectionLevel:"HSM",verifiedDigestCrc32c:true,
    signature:Buffer.from(vector.der,"hex"),signatureCrc32c:{value:vector.signatureCrc}};
}
function fixture() {
  const f={calls:[],record:{...approval},time:15,reply:()=>response()};
  f.options={issuer,publicKey,keyVersion,readSigningApproval:()=>f.record,now:()=>f.time,
    client:{asymmetricSign:async request=>{f.calls.push(request);return [f.reply()];}}};
  return f;
}

for (const vector of vectors) test("KMS to pinned v1 proof for "+vector.claim.kind,async()=>{
  const f=fixture();
  f.reply=()=>response(vector);
  const signer=bindKmsSigning(f.options);
  const raw=await signer.signMessage(bytes(vector.claim));
  assert.deepEqual(f.calls,[{name:keyVersion,digest:{sha256:Buffer.from(vector.digest,"hex")},
    digestCrc32c:{value:vector.digestCrc}}]);
  assert.equal(raw.length,64);
  const signature=Buffer.from(raw).toString("hex");
  verifySignature(signer.publicKey,vector.claim,signature);
  assert.ok(await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},publicKey,raw,bytes(vector.claim)));
  assert.throws(()=>verifySignature(publicKey,{...vector.claim,uid:"other"},signature));
});

test("only an approved current P-256 version with the independent SPKI pin can bind",()=>{
  assert.throws(()=>bindKmsSigning());
  const f=fixture();
  for (const key of Object.keys(f.options).filter(k=>k!=="now"))
    assert.throws(()=>bindKmsSigning({...f.options,[key]:undefined}));
  for (const patch of [{approved:false},{issuer:"other"},{issuedAt:16},{expiresAt:15},{algorithm:"RSA"},
    {publicKeySha256:"0".repeat(64)},{keyVersion:keyVersion+"1"},{protectionLevel:"unknown"},{extra:true}]) {
    f.record={...approval,...patch};
    assert.throws(()=>bindKmsSigning(f.options));
  }
  for (const bad of ["",keyVersion.split("/cryptoKeyVersions/")[0],keyVersion.slice(0,-1)+"latest",
    keyVersion.slice(0,-1)+"0",keyVersion+"/other"]) {
    f.record={...approval,keyVersion:bad};
    assert.throws(()=>bindKmsSigning({...f.options,keyVersion:bad}));
  }
  assert.equal(f.calls.length,0);
});

test("invalid input, untrusted issuer and revoked configuration never dispatch",async()=>{
  const f=fixture(),signer=bindKmsSigning(f.options);
  for (const input of [Buffer.from("not json"),Buffer.from(" "+canonicalJSON(source)),
    bytes({...source,keyVersion}),bytes({...receipt,attemptClosed:false}),bytes({...source,candidateIds:[]}),
    bytes({...source,issuer:"other"}),bytes({...source,kind:"arbitrary"}),bytes({...source,domain:"other"})])
    await assert.rejects(signer.signMessage(input));
  f.record=null;
  await assert.rejects(signer.signMessage(bytes(source)));
  assert.equal(f.calls.length,0);
});

test("reject unverified digest, wrong version, wrong protection level and damaged responses",async()=>{
  const f=fixture(),signer=bindKmsSigning(f.options);
  for (const patch of [{verifiedDigestCrc32c:false},{verifiedDigestCrc32c:undefined},{name:keyVersion+"1"},
    {protectionLevel:"SOFTWARE"},{signatureCrc32c:{value:0}},{signatureCrc32c:null},
    {signature:undefined},response(vectors[1])]) {
    f.reply=()=>({...response(),...patch});
    await assert.rejects(signer.signMessage(bytes(source)));
  }
});

test("reject malformed DER and incorrect signatures even when transport checksums match",async()=>{
  const f=fixture(),signer=bindKmsSigning(f.options);
  for (const [der,crc] of [
    ["30440220f2f10dc6f4462d7975f925e10ffce36f8c7813bb698af41723530c570f5aaa07022044df91f95cfc6c0271f6f4d9bfe2e008c15ea9ce5968a59a91b45a6cdf166392",2413707774],
    ["3045022100f2f10dc6f4462d7975f925e10ffce36f8c7813bb698af41723530c570f5aaa07022044df91f95cfc6c0271f6f4d9bfe2e008c15ea9ce5968a59a91b45a6cdf16639200",4027592354],
    ["3045022100f2f10dc6f4462d7975f925e10ffce36f8c7813bb698af41723530c570f5aaa07022044df91f95cfc6c0271f6f4d9bfe2e008c15ea9ce5968a59a91b45a6cdf166391",899196500],
    ["300702020001020101",2798240596],
    ["3006020100020101",1032045808]
  ]) {
    f.reply=()=>({...response(),signature:Buffer.from(der,"hex"),signatureCrc32c:{value:crc}});
    await assert.rejects(signer.signMessage(bytes(source)));
  }
});

test("revocation, repinning, expiry and provider failure suppress release with no fallback",async()=>{
  for (const change of [f=>{f.record.approved=false;},f=>{f.record.expiresAt++;},
    f=>{f.time=20;},()=>{throw Error("private provider detail");}]) {
    const f=fixture(),signer=bindKmsSigning(f.options);
    f.reply=()=>{change(f);return response();};
    await assert.rejects(signer.signMessage(bytes(source)),{message:"Cloud KMS signature unavailable"});
    assert.equal(f.calls.length,1);
  }
});
