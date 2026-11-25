# Overhead

A live map of real aircraft flying near you. It runs on your own computer and is free: no API keys, accounts or paid services.

**Coverage is incomplete. Not for navigation.**

## Setup

Needs Node 22 or newer (built and tested on Node 26, macOS). There is nothing to install.

```
npm start     # then open http://127.0.0.1:4173
npm test      # never contacts a live API
```

| Variable | Effect |
| --- | --- |
| `PORT=4174 npm start` | Use another port |
| `OVERHEAD_OPENSKY=off npm start` | Leave OpenSky out (see its terms below) |

The server listens on 127.0.0.1 only, so other devices cannot reach it.

## On Vercel

`vercel.json` and `api/index.js` run the app as a public website. Anyone can visit, so it uses only sources whose terms allow that:

- **Planes come from adsb.lol only.** Its 500 requests a day are spent at one every 30 s, easing to 60 s and then 3 minutes as they run down: about 7 hours of viewing a day in total. Visitors looking at different places take turns.
- **No likely routes.** adsbdb's route data may not be published without permission.
- adsb.fi (personal use only) and OpenSky are never contacted from there. Do not add them without permission from their owners.
- Protect preview and per-deployment addresses (Vercel's Standard Protection). Deployments made before the site was public contain the other sources.

The project is connected to its GitHub repository: a push to `main` deploys to production, and a push to any other branch makes a locked preview. Run `npm test` before pushing, because Vercel does not run the tests. To undo a bad deploy, use `vercel rollback`, but never to a deployment made before the site was public: it would serve the restricted sources to everyone.

Differences from running it yourself:

- Request counts live as long as one function instance. A new instance starts again from zero, and two instances can each make a request, so the limits are close but not guaranteed. The remaining count that adsb.lol reports is still respected.
- Your rounded location is sent to the function in a header rather than the address, so that it stays out of request logs. Vercel can see traffic to its servers, including visitors' IP addresses.

## Data sources and limits

Terms and limits were checked on 25 Nov 2026.

| Source | Used for | Published limit | What Overhead does |
| --- | --- | --- | --- |
| [adsb.fi](https://github.com/adsbfi/opendata) | Aircraft, first choice | 1 request per second. Personal, non-commercial use; must cite and link adsb.fi | At most one per 10 s |
| [adsb.lol](https://www.adsb.lol/docs/open-data/api/) | Aircraft, fallback | 500 per day per IP, resets 00:00 UTC. Data under ODbL 1.0 | At most one per 3 min, 480 a day |
| [OpenSky](https://openskynetwork.github.io/opensky-api/rest.html) | Aircraft, last resort | 400 credits per day; larger areas cost more | At most one per 5 min, 380 credits a day |
| [adsbdb](https://github.com/mrjackwills/adsbdb) | Likely route | None stated. Route data may not be copied into other databases | Only when you select a plane; one per second, 1,000 a day; kept in memory for 24 h, never on disk |
| [NOAA GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) | Wind, rain, snow, cloud | None stated; open data, no account. Attribution requested, no implied endorsement | One worldwide download (0.6 to 2 MB) per field and hour, only while a visible tab shows it; 400 requests a day |
| [GeoNames](https://www.geonames.org/) | City search | None: the list is a local file. CC BY 4.0, credit required | Never contacted while running |
| [EOxCloudless 2016](https://cloudless.eox.at/) | Satellite view | None stated. CC BY 4.0, credit required | Loaded by the browser only in satellite view. Pictures from 2016 and 2017, not live; detail about 10 m |
| [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | 3D terrain | None stated; open data, no account. Several credits required, in `public/vendor/terrain/` | Loaded by the browser only in 3D |
| [OpenFreeMap](https://openfreemap.org/) | Map | None. Attribution required | Loaded by the browser |

OpenSky's terms page refused automated reading (HTTP 403). Its API documentation describes research and non-commercial use. Read [the terms](https://opensky-network.org/about/terms-of-use) yourself, or turn it off as shown above.

How polling works:

- The server asks a source only while answering a browser request, and tabs share the result. More tabs never means more requests, and nothing is polled when no tab is visible.
- If a source fails, the next one is used and the failed one is retried with growing pauses. `Retry-After` is honoured. Overhead goes back to adsb.fi when it recovers.
- Request counts are saved in `data/requests.json`, so a restart does not reset a budget. Delete `data/` to clear them.

## Good to know

- Planes disappear after 60 s without a new position. On a fallback source, which updates every 3 or 5 minutes, the map is therefore empty for part of each cycle. The app says so and counts down.
- Notifications work only while an Overhead tab is visible, because polling stops otherwise.
- In 3D, planes and land are drawn at twice their real height. Planes sit at their reported altitude with a line to the ground. Turn the view by dragging with the right button, or with two fingers.
- Search any city of about 15,000 people or more, or type coordinates. Distances, directions and weather are then for that place. Your own position and recent places are offered when you click the search box.
- Elevation angles assume you are at sea level with a clear horizon. Directions are from true north.
- Likely routes come from a callsign database and are sometimes wrong.
- Wind, rain, snow and cloud are a computer forecast for the hour shown, not a measurement or radar, on a 0.25° grid (about 28 km). They are redrawn as lines and colours and are not official NOAA output. Cloud is the total for that moment; other sites often show an hourly average, so numbers can differ. Heights for pressure levels are approximate. The arrow points the way the air moves; "from" is where it comes from. Weather is hidden in demo mode. With weather on, click an empty spot on the map to read it there. Colours are drawn in your browser.
- Near the 180° meridian, an OpenSky search is cut at the line.
- Demo mode (Settings) shows made-up aircraft under a permanent "SIMULATED DATA" banner. It never starts by itself.

## Privacy

- City searches happen in the browser and are sent nowhere.
- Your location, recent places, settings and notification history stay in your browser's localStorage.
- Location is rounded to 2 decimals (about 1 km) before it leaves the page. Only the rounded value reaches an aircraft source. It is never logged or written to disk by the server.
- Like any web request, calls to these services show them your IP address. Map tiles for the area you view come from OpenFreeMap (and EOX or AWS in satellite or 3D), and selecting a plane sends its callsign to adsbdb.
- Wind files cover the whole world, so fetching them says nothing about where you are.
- Requests use a generic User-Agent with no personal details.

## Layout

`server/` is the Node server (built-in modules only). `public/` is the frontend, with no build step; `public/js/lib/` holds the pure logic shared with the tests. `public/vendor/` has MapLibre GL JS 6.19.0, unmodified, with its licence and checksums, plus the Unbounded and Onest fonts (SIL Open Font License) and the GeoNames city list. `tools/build-cities.mjs` rebuilds that list.
