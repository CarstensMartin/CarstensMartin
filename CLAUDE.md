# CarstensMartin: Martin Carstens' GitHub profile README

Personal repo, public, LIVE at github.com/CarstensMartin. Ava commits to branches; going to `main` publishes, so `main` waits for Martin's GO. Everything here is public: no secrets, client names or unreleased project names.

## Stack

- Node 22 (the Action) for `tools/readme-check.mjs`, zero dependencies.
- Python 3 with `fonttools` and `brotli` for `tools/build_banner.py`.
- Font: Outfit (SIL OFL 1.1), subset to WOFF2 in `assets/fonts/`, source sha256 in `assets/fonts/README.md`.

## Commands

```bash
python3 tools/build_banner.py          # rebuild assets/banner-dark.svg and banner-light.svg
node tools/readme-check.mjs .          # the gate: must end "0 fail"
node tools/readme-check.mjs . --offline
```

The one expected warn: LinkedIn answers robots with 999, so its link cannot be verified.

## Deltas from the workspace rules

- Personal area: no `ops/` folder, so the live state below lives in this file instead of `ops/HANDOVER.md`.
- `tools/readme-check.mjs` is VENDORED from the workspace skill `github-profile-readme` (its line 2 carries the canonical sha256). Never edit it here; re-vendor from the canonical copy.
- The banner SVGs are generated. Never edit them by hand; change `tools/build_banner.py` and rebuild.

## Danger zones

- Never animate a `clipPath` or `mask` in the banner: Safari ignores it inside `<img>` and shows every tagline at once.
- Anything that moves across the text keeps its right edge fixed, or it slides over the circuit art.
- Banner text under about 26 px source size is unreadable on a phone (the banner scales to 0.31).
- Check the banner frame by frame in Chromium AND WebKit before `main`: both defects above showed only in WebKit or only on a frame.

## Deploy

Pushing to `main` is the deploy (GitHub renders the README). Work on a branch, check the branch's rendered view on github.com, then squash to `main` on Martin's GO.

## Lineage

- `tools/readme-check.mjs`: vendored from AI_WORKSPACE `CLAUDE-Models/scripts/readme-check.mjs`.
- `assets/fonts/outfit-*.woff2`: from google/fonts `ofl/outfit/Outfit[wght].ttf`.

## Live state (outside the repo)

| Item | Status | Value | Verified |
| --- | --- | --- | --- |
| Profile README | LIVE | `main` | 2026-11-29 |
| Action `readme-check` | LIVE | every push and PR, actions pinned by commit sha; seen red on a missing alt text, then green | 2026-11-29 |
| Pinned repos | LIVE | exactly one, this repo; set in the profile's "Customize your pins" dialog (GitHub has no API for pins) | 2026-11-29 |
| Description and topics | LIVE | banner and README check description; topics `github-profile`, `readme`, `svg-animation` | 2026-11-29 |
| Public repos | LIVE | 3 public: this repo and the 2 Chrome extension privacy-policy repos (`adv-call-outcome-panel-privacy`, `volume-slider-for-google-meet-privacy`, whose Pages sites are the Web Store privacy URLs). 88 coursework repos set private on Martin's yes: 83 `Level-N-Task-*` bootcamp repos and `ITUEA2-44`, `ITPLA1-44-Assignment`, `BlackJack`, `Tamagotchi`, `deliverySystem` (91 public before = 83 + 5 + 3) | 2026-12-04 |
