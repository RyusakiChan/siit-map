# SIIT Map

A phone-first 3D web map of the 5-floor SIIT Main Building at Thammasat University Rangsit campus, hosted on GitHub Pages. This is an unofficial student project.

**Open the map:** https://ryusakichan.github.io/siit-map/

## Help us

Anyone can contribute. If you can visit the building, add a missing room name, opening hours or a photo in your browser, no code needed. If you can't, pick a job marked `code` or `room info`. Start with [CONTRIBUTING.md](CONTRIBUTING.md) ([ภาษาไทย](CONTRIBUTING.md#ช่วยทำ-siit-map)) and the [job list](https://github.com/RyusakiChan/siit-map/issues).

## Requirements

Node.js 22 or newer.

## Commands

```
npm install      # install dependencies
npm run dev      # dev server at http://localhost:5173
npm run build    # type-check and build to dist/ (base path /siit-map/)
npm run preview  # serve the production build
npm test         # unit tests (vitest), including the building.json data check
npm run lint     # ESLint
```

After cloning on Windows, run `~/.claude/scripts/Sync-CodexWorkspace.ps1 -Project <folder>` to relink `.claude/skills`.

## Credits

The building outline comes from OpenStreetMap (way 195958489). © OpenStreetMap contributors, licensed under the [ODbL](https://opendatacommons.org/licenses/odbl/).

## License

- **Code:** [MIT](LICENSE).
- **Building data** (`src/data/building.json`): [ODbL 1.0](DATA-LICENSE.md), built on the OpenStreetMap outline.
- **Photos** (`public/photos`): [CC BY 4.0](DATA-LICENSE.md).

See [DATA-LICENSE.md](DATA-LICENSE.md) for credit and share-alike details.
