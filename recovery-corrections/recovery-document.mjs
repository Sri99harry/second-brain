import {TYPES} from "../js/parser.js";
import {recordIssue} from "../js/version-check.js";

// Intersection of application types and the reviewed, undeployed
// firestore.m01.rules supportedRecord() list. Rule changes require review.
const reviewedTypes = new Set(["thought","note","research","task","area","notebook",
  "topic","project","resource","movie","series","book","playlist"]);
const allowed = TYPES.filter(type => reviewedTypes.has(type));

export function recoveryDocumentIssue(node) {
  // Validate the exact payload. Never normalize, stamp or redact it here.
  return recordIssue(node, allowed, {firestore:true});
}
