# site

The project website, for kapelle.dev. Plain HTML, CSS and one small script.
There is no build step and no dependency.

| Path | What it is |
| --- | --- |
| `index.html` | The home page. |
| `guide/index.html` | The guide: install, setup, rooms, loops, runs, agents, modes, config. |
| `404.html` | The page for an unknown path. |
| `style.css` | One stylesheet for every page. Light and dark themes in the style of the "Forge — AI Code IDE" kit from uikits.tech (MIT). |
| `site.js` | The theme picker, the install tabs, the copy buttons, the guide's contents, the Fig. 01 replay and the vim status line with its keys (`j` `k` `gg` `G` `t`). |
| `fonts/` | Inter for text and JetBrains Mono for code, self-hosted, with their SIL Open Font Licenses. |
| agent logos | Inline in `index.html`. Codex is from Lobe Icons (MIT); the others are from Simple Icons (CC0). Each mark belongs to its owner. |
| `_headers` | Response headers for Cloudflare Pages. |

The TUI figures on the home page are stills, drawn in HTML. They follow the
`fix-issue` loop (`.kapelle/loops/fix-issue.md`). Replace them with terminal
recordings of the real screen when there is time.

## Preview

```bash
python3 -m http.server -d site 8000    # then open http://localhost:8000
```

## Deploy

Cloudflare Pages, connected to this repository:

- Production branch: `master`
- Build command: none
- Build output directory: `site`
- Build watch paths: `site/*`
