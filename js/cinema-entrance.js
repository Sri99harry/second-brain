import { esc } from "./util.js";

export const CINEMA_ENTRANCE_CATEGORIES = [
  { name: "Formats", palette: "Midnight Blue", color: "#294B70", slug: "formats", image: "assets/cinema-categories/formats.webp", route: "#/cinema/formats" },
  { name: "Genres", palette: "Crimson", color: "#9E343D", slug: "genres", image: "assets/cinema-categories/genres.webp", route: "#/cinema/genres" },
  { name: "Languages", palette: "Emerald", color: "#28765D", slug: "languages", image: "assets/cinema-categories/languages.webp", route: "#/cinema/languages" },
  { name: "World Cinema", palette: "Bronze", color: "#A67848", slug: "world-cinema", image: "assets/cinema-categories/world-cinema.webp", route: "#/cinema/world-cinema" },
  { name: "Actors' World", palette: "Burgundy", color: "#792D49", slug: "actors-world", image: "assets/cinema-categories/actors-world.webp", route: "#/cinema/actors" },
  { name: "Directors' World", palette: "Steel Blue", color: "#607D96", slug: "directors-world", image: "assets/cinema-categories/directors-world.webp", route: "#/cinema/directors" },
  { name: "Writers' World", palette: "Amber", color: "#C18A36", slug: "writers-world", image: "assets/cinema-categories/writers-world.webp", route: "#/cinema/writers" },
  { name: "Characters' World", palette: "Violet", color: "#7351A0", slug: "characters-world", image: "assets/cinema-categories/characters-world.webp", route: "#/cinema/characters-world" },
  { name: "Best of Cinema", palette: "Royal Gold", color: "#D4AF37", slug: "best-of-cinema", image: "assets/cinema-categories/best-of-cinema.webp", route: "#/cinema/best-of-cinema", note: "Opens Best of Cinema, ranked by the 75-point rating engine." },
  { name: "The Art of Cinema", palette: "Teal", color: "#258D91", slug: "the-art-of-cinema", image: "assets/cinema-categories/the-art-of-cinema.webp", route: "#/cinema/art", note: "Opens your personal filmmaking reference library." },
  { name: "Adaptations", palette: "Sepia", color: "#94745C", slug: "adaptations", image: "assets/cinema-categories/adaptations.webp", route: "#/cinema/adaptations" },
  { name: "Analytics", palette: "Indigo", color: "#5055A0", slug: "analytics", image: "assets/cinema-categories/analytics.webp", route: "#/cinema/analytics", note: "Opens Cinema Analytics from your ratings and viewing history." },
];

export function mountCinemaEntrance(host) {
  host.classList.add("cinema-entrance");
  host.innerHTML = `
    <section class="cinema-premium cinema-portal" aria-labelledby="cinema-portal-title">
      <div class="cinema-portal-screen">
        <header class="cinema-portal-header">
          <h1 id="cinema-portal-title">Cinema</h1>
        </header>
        <nav class="ce-collection cinema-portal-posters" aria-label="Cinema categories">
          ${CINEMA_ENTRANCE_CATEGORIES.map(item => `<a class="cinema-portal-card" href="${item.route}">
            <img src="${item.image}" width="768" height="1024" alt="">
            <span>${esc(item.name)}</span>
          </a>`).join("")}
        </nav>
      </div>
    </section>`;

  return {
    stop() {
      host.classList.remove("cinema-entrance");
    },
  };
}
