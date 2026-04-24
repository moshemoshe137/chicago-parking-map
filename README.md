# Chicago Parking Map

Interactive map of active Chicago residential parking permit zones.

Published at:

- https://moshemoshe137.github.io/chicago-parking-map/
- https://moshe-rubin.com/chicago-parking-map/

The page fetches public data at runtime:

- Chicago parking permit zones CSV from the City of Chicago data portal.
- Chicago street-centerline GeoJSON from the City of Chicago `osd-street-center-line`
  repository.
- Carto basemap tiles and Leaflet from public CDNs.

## Local preview

Open `public/index.html` in a browser.

## Publishing

This repository is the source of truth for the map. The GitHub Pages workflow deploys
`public/` as the root of `https://moshemoshe137.github.io/chicago-parking-map/`.

A separate workflow publishes `public/` into `moshemoshe137/moshe-rubin.com` at
`chicago-parking-map/`.

To enable publishing, add a repository secret named `WEBSITE_DEPLOY_TOKEN` with
permission to push to `moshemoshe137/moshe-rubin.com`.
