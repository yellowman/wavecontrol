# README screenshots

Run from the repository root with Node.js 22.4 or newer and a local Chromium installation.

```sh
WAVECONTROL_CHROMIUM=/usr/bin/chromium node docs/screenshots/capture.mjs
```

The executable defaults to `chrome` on PATH. The script overwrites the ten 1920 × 1080 PNGs here. Review them before committing.

Chromium opens the repository's web UI in a temporary profile. DevTools intercepts requests and serves local files, mock API responses and a fictional basemap. The UI draws the links from the simulated parent IDs. No running WaveControl instance, credentials, map service or npm packages are needed.

The fixture contains 700 Ubiquiti APs and 100 each of Tarana BN, Cambium PMP and Cambium ePMP, with 10,000 customer radios in total. The three vendor screenshots use the Quality tabs with a subscriber selected. The ePMP view filters the Cambium table by family. It uses invented names, private addresses and locally administered MACs. Timestamps are relative to capture time. The script checks the Quality totals, page width, missing values and image size.
