export const projectId="demo-second-brain-f2";
export function requireEmulators() {
  if (process.env.GCLOUD_PROJECT!==projectId ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19099" ||
      process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18080")
    throw Error("Local F2 emulators required");
}
