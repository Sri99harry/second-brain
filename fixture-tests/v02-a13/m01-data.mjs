const when = "2026-01-01T00:00:00.000Z";
const film = { id: "film", title: "Legacy", type: "movie", content: "Synthetic",
  createdAt: when, updatedAt: when, tags: [], links: [], meta: { rating: 7 },
  fm: { title: when }, fr: { title: 4 }, rev: 4 };
const note = { ...film, id: "note", type: "note", title: "Unsent edit", meta: {} };
const future = { id: "future", type: "cinema_rating", opaque: [1,2,3] };
const records = [film, note, future];
const pending = {
  seeded: 1, deleted: ["gone"],
  "deletion-ops": { gone: { opId: "pending-delete-01", status: "pending", lifecycle: "create" } },
  restorations: { film: when },
  "restoration-revisions": { film: { restoreId: "restore-01", opState: "new-import" } },
  "write-drafts": [{ draftId: "retry", id: "draft", input: { title: "Retry me" } }],
  "sync-acks": [["note", { revision: 3 }]], "restore-checks:local": [["film", "digest"]],
  "rev-seq": 50
};

export { film, note, future, records, pending };
