# WalkPlan

Walk through your home holding your phone, and WalkPlan draws the floor plan.
When it can't work something out, it sends you to that spot: a pink arrow, a
beacon in the camera view and a ring on the minimap show where to look and why.
Examples: "I haven't seen this spot", "Is there a doorway here?", "Focus on this
wall — I only caught 40% of it", "It's on the other side of a wall — go through
a doorway".

It's a static web app (plain HTML and JavaScript modules, no build step).

## Modes

| Mode | Phones | How it works |
|------|--------|--------------|
| **AR scan** | Android + Chrome with ARCore (Google Play Services for AR) | WebXR gives the phone's 6-DoF position. A fan of hit-test rays (plus the depth API where the phone has it) finds walls, floor and furniture tops. |
| **Trace mode** | Any phone, including iPhone | Counts steps and reads the gyro heading (or the compass if there's no gyro). Phones with no direction sensor get **↰ Left / ↱ Right corner** buttons instead (corners are assumed to be 90°). Phones with no step counter ask for each wall's length. Walk along the walls with the wall on your right, and tap **Corner** at each corner and **Door** at doors. When you close a room it checks that the loop adds up. If not, it asks you to re-walk the least reliable wall. |
| **Demo** | Any browser | A simulated apartment with a virtual walker. Use the arrow keys / WASD, or turn on **Autopilot**, which follows the guidance. |

After scanning, the **plan view** lets you:
- fix the plan: delete walls, add walls (snapped to 90°), add doors, turn gaps into doors, openings or walls, rename rooms
- export it as **PNG**, **SVG** or **JSON**
- save it in the browser

## How the AR scan figures out the plan

1. **Occupancy grid** (`js/grid.js`, 5 cm cells). Every observation is a ray from the phone to the point it hit. Cells along the ray are marked free, and the end cell gets wall evidence. A surface only counts as a wall if it was seen above ~1.1 m, so sofas, beds and counters don't turn into walls.
2. **Wall extraction** (`js/extract.js`). Finds the dominant wall direction, fits straight wall lines at 0° and 90° to it, and splits them into segments. Each gap is then classified from what the grid saw inside it: **door** (free, under 1.3 m), **opening** (free, wider) or **unknown**. Wall ends are snapped into corners. Rooms are flood-filled between the walls.
3. **Guidance** (`js/guide.js`). Ranks the spots it can't resolve:
   - edges of the mapped floor next to space nobody has looked at
   - unknown gaps in walls
   - walls with patchy coverage
   - cells with conflicting evidence (glass, mirrors)

   It keeps one target until it's resolved ("Got it ✓"), skipped, or it gives up after 45 s.

## Run it

Phones only allow the camera, AR and motion sensors over **HTTPS**.

- **GitHub Pages:** merge to `main`, then in the repo set *Settings → Pages → Source* to **GitHub Actions**. The included workflow then deploys on every push to `main`, at `https://<user>.github.io/walkplan/`.
- **Locally:** run `python3 -m http.server 8000` and open `http://localhost:8000`. That's fine for the demo on a computer. To use your phone, serve it over HTTPS, e.g. with `npx localtunnel --port 8000` or `cloudflared tunnel --url http://localhost:8000`.

## Tips

- Turn on the lights and open interior doors.
- Hold the phone at chest height, tilted slightly down so it sees where the floor meets the wall.
- Move and turn slowly. If you can't satisfy a target (say, a wall hidden behind a wardrobe), tap **Skip spot**.
- In trace mode, set your step length in *Settings*. The default is 0.7 m; walking 10 steps along a tape measure gives a good value.

## Limitations

- Walls at angles other than 0°/90° to the main direction aren't extracted. Draw them in the editor.
- Trace mode drifts over long distances. It works best room by room.
- Without a direction sensor, trace mode can't follow you between rooms. Each new room is placed beside the previous ones, and you drag (and rotate) it into place in the plan view.
- iPhones have no WebXR in Safari, so they get Trace mode.
