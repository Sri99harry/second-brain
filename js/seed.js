// Seed content: runs once on a first boot so linking and tags are visible immediately.
// Everything here is ordinary nodes — editable and deletable like anything you capture.

const day = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * day).toISOString();

export function seedNodes() {
  return [
    {
      id: "seed-capture-first",
      title: "Capture before you organise",
      type: "thought",
      content:
        "The cost of a lost idea is higher than the cost of a messy inbox. Dump it into the brain, tag it later.\n\n- One line is enough\n- #mindset over structure\n\nSee [[Deep Work]] for the focus angle, and [[The messy first draft]] for why rough notes beat polished notes.",
      createdAt: ago(1),
      updatedAt: ago(1),
      tags: ["mindset", "workflow"],
      links: [],
      meta: {},
    },
    {
      id: "seed-messy-draft",
      title: "The messy first draft",
      type: "research",
      content:
        "Notes on why the first pass should be ugly:\n\n> The blank page is a sorting problem, not a writing problem.\n\nTags that keep coming back: #writing #mindset.\n\nFollow-up: test whether capturing in **one line** changes how often I return to a note.",
      createdAt: ago(3),
      updatedAt: ago(3),
      tags: ["writing", "mindset"],
      links: [],
      meta: {},
    },
    {
      id: "seed-deep-work",
      title: "Deep Work",
      type: "book",
      content:
        "Cal Newport's argument: deep work is becoming rare and therefore valuable.\n\nKey line: *Clarity about what matters provides clarity about what does not.*\n\n#focus #mindset",
      createdAt: ago(6),
      updatedAt: ago(6),
      tags: ["focus", "mindset"],
      links: [],
      meta: { author: "Cal Newport", year: 2016, status: "reading" },
    },
    {
      id: "seed-prisoners",
      title: "Prisoners",
      type: "movie",
      content:
        "Two hours of dread that earns its runtime. The diner scene is the whole film in one shot.\n\n#thriller #slow-burn",
      createdAt: ago(9),
      updatedAt: ago(9),
      tags: ["thriller", "slow-burn"],
      links: [],
      meta: { year: 2013, rating: 8.1, director: "Denis Villeneuve" },
    },
    {
      id: "seed-focus-playlist",
      title: "Late night focus",
      type: "playlist",
      content: "Instrumental only, no lyrics, nothing that asks for attention. #focus #music",
      createdAt: ago(12),
      updatedAt: ago(12),
      tags: ["focus", "music"],
      links: [],
      meta: { tracks: 12, embedUrl: "" },
    },
    {
      id: "seed-read-notes",
      title: "Read the Deep Work notes before Sunday",
      type: "task",
      content: "Pull the highlights out of [[Deep Work]] and fold them into [[The messy first draft]]. #admin",
      createdAt: ago(2),
      updatedAt: ago(2),
      tags: ["admin"],
      links: [],
      meta: { done: false },
    },
  ];
}
