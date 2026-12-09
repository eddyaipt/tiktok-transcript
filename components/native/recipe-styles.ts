// The site's own visual recipe, written by the design stage and owned by the
// site's engineer from then on. PageRenderer links it in every page's <head>;
// the platform ships no stylesheet of its own, so the site's look is this
// recipe and the styles its engineer writes. Rules that fetch, execute or
// cover the page are not allowed in it.
export const recipeStyles: string = ":root{--background:#12343a;--surface:#1c464d;--text:#f3efe4;--accent:#e2f26b;--secondary:#9fd4c8;--ink:#142226;--heading-font:Fraunces,Georgia,serif;--font:Outfit,Segoe UI,sans-serif}html,body{background:var(--background);color:var(--text);font-family:var(--font);font-size:18px;line-height:1.55}h1,h2,h3{font-family:var(--heading-font);font-weight:560;text-wrap:balance}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}";
