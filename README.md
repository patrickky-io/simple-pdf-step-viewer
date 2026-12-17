# Simple PDF STEP Viewer

Check part drawings (PDF) against their 3D models (STEP) side by side.

Open a folder and every drawing is paired with its model by file name, one tab per part.
Mark each part **OK** or **Issue**, measure the model like in a CAD program, and export the
review as a CSV. Everything runs locally and works offline. No files are uploaded anywhere.

![Drawing and model side by side, with two holes measured in the 3D view](docs/screenshots/split-view.png)

*The drawing of DP-102 says the holes are 40 mm apart. Inspect shows that the model has them 45 mm apart, so the part is marked as an Issue.*

## Download

Get **`SimplePdfStepViewer.exe`** from the [latest release](https://github.com/patrickky-io/simple-pdf-step-viewer/releases/latest)
and double-click it. Nothing needs to be installed; Windows 10/11 with Microsoft Edge (built in) is all it needs.

> Windows SmartScreen may say *"Windows protected your PC"* the first time, because the exe is new and
> unknown to Windows. Click **More info → Run anyway**, or right-click the downloaded exe → **Properties** →
> tick **Unblock** before starting it. Releases are being set up for free code signing through
> [SignPath](CODE_SIGNING_POLICY.md); the warning fades as signed releases build up downloads.

The viewer opens in its own window. Behind the scenes, a tiny web server runs that only this PC can reach
(`http://127.0.0.1:47321`). It stops by itself a few seconds after you close the last viewer window.

## Tutorial

### 1. Open a folder of drawings and models

Click **Folder** (or press `Ctrl+Shift+O`) and pick a project folder. You can also drag files or folders
anywhere into the window. **Subfolders are searched too** (up to 8 levels deep), and drawings and models
are paired across them. So layouts like `Drawings/…` + `Models/…`, or `PDF/rev2/…` + `STEP/…`, just work.

Drawings and models in separate folders also pair in two other cases:

- **One at a time:** you open the drawings folder, then the models folder. A file joins the matching part from the other folder when there is exactly one.
- **Together:** you drag both folders into the window at once.

Hover over a part to see which subfolder each file came from.

To try it out, open the [`examples/Demo project`](examples/Demo%20project) folder from this repository. It has
five demo parts. One of them has a deliberate mistake for you to find.

Drawings and models are paired when their names match after ignoring:

| Ignored | Example |
| --- | --- |
| upper / lower case, the extension | `Bracket.PDF` ↔ `bracket.step` |
| spaces, `_`, `-`, `.` | `DP-104 Motor Mount` ↔ `DP-104-Motor-Mount` |
| the words *drawing*, *dwg*, *drw* | `DP-101 Base Plate Drawing.pdf` ↔ `dp-101_base_plate.step` |
| a trailing version: `v3`, `rev 2`, `r1` | `DP-102 Angle Bracket v2.pdf` ↔ `DP-102 Angle Bracket.stp` |

A part with only a drawing or only a model still opens. Its tab shows the missing half crossed out:

![A part whose model is missing: the 3D chip is crossed out](docs/screenshots/missing-model.png)

**Changed a file?** Save it in your CAD program and switch back to the viewer: changed drawings and models
are read again automatically. You can also click **Reload** (or press `F5`). Your page, zoom, 3D view and
review marks stay. New files that you add to the folder appear when you open the folder again.

### 2. Check the drawing against the model

Each tab is one part. Choose what to see with **Drawing / Split / Model** (keys `1` `2` `3`),
and drag the divider to resize the two halves.

- **Drawing:** continuous scroll or one page at a time (`S` / `P`); fit page, fit width or zoom (`Ctrl+wheel`); rotate (`R`); select and copy text. Click the half-moon button for inverted "dark drawings".
- **Model:** use the standard views **Iso, Front, Back, Left, Right, Top, Bottom**, or `Ctrl+1` … `Ctrl+7` as in SolidWorks. They use a flat, non-perspective projection, so they line up with the drawing views. The bottom-left corner shows the overall size (X × Y × Z mm).
- **Orientation cube:** the cube in the bottom-left corner turns with the model and shows the X / Y / Z axes.
  - Click a **face** (FRONT, TOP, RIGHT…), an **edge** (45° views) or a **corner** (isometric views) to turn smoothly to that view.
  - Drag the cube to orbit.
  - The ⌂ button (it appears on hover) goes back to the home isometric view.

### 3. Measure with Inspect

Click **Inspect** (or press `M`), then click on the model:

| Click on | You get |
| --- | --- |
| a **hole** or **cylinder** | diameter, radius, depth, axis |
| a **countersink / chamfer** (cone) | included angle, large and small Ø, depth |
| a **round / fillet** | radius and sweep angle |
| a **flat face** | area, normal direction, position (e.g. *Z = 10*) |
| a **circular edge** | diameter, center, axis |
| a **straight edge** | length and direction |
| a **corner** | X, Y, Z coordinates |

Click a **second** item to measure between the two. Depending on what you picked, you get the distance
between parallel faces, hole axis to hole axis, center to center, point to face, the minimum distance,
and the angle between them. Click any value to copy it.

**Look at** (or `Ctrl+8`, "normal to") turns the view to look straight at the selected face or down the
hole axis. `Esc` clears the selection.

| Countersink | Hole |
| --- | --- |
| ![Inspecting a countersink: 90°, Ø12.6 / Ø6.6](docs/screenshots/inspect-countersink.png) | ![Inspecting a hole: Ø22, depth 7.5](docs/screenshots/inspect-hole.png) |

### 4. Mouse navigation like your CAD program

Pick your style in the mouse menu under the view buttons. The `⇅` button next to it reverses the wheel zoom.

| Style | Rotate | Pan | Zoom |
| --- | --- | --- | --- |
| **SolidWorks** (default) | middle-drag | `Ctrl` + middle-drag | wheel, or `Shift` + middle-drag |
| **Fusion 360** | `Shift` + middle-drag | middle-drag | wheel |
| **Tinkercad** | right-drag | `Shift` + right-drag or middle-drag | wheel |
| **Viewer (left drag)** | left-drag | right or middle-drag | wheel |

In every style:

- Click or drag the orientation cube to pick or turn the view.
- Double-click the middle button to fit the model.
- Double-click a point to rotate around it.
- Use the arrow keys to rotate the model by 15° (`Shift`: 90°) while the mouse is over the model.
- Zoom goes towards the mouse cursor.

### 5. Review and export

- Mark the part **OK** (`C`) or **Issue** (`X`), and type a note. A part flagged as an Issue jumps to the note box.
- **Next to check** (`N`) opens the next part you haven't marked yet.
- The part list shows your progress. Filter it with **All / To check / Issues / OK** or by typing.
- **Export review** saves a CSV of every part's status and note, ready for Excel or e-mail.

Marks and notes are remembered on this PC, so they're there when you reopen the same folder.

### 6. Many files open at once

- Tabs are coloured by folder. Scroll them with the mouse wheel, drag to reorder, and middle-click to close. Right-click a tab for *close others / close folder / mark*.
- `Ctrl+K` lets you type part of a name to jump to any open part. `Alt+←` / `Alt+→` go to the previous / next tab.
- Collapse the part list to a slim strip with `«` (or `Ctrl+B`). It still shows each part's status, and clicking one opens it. Drag the list's right edge to make it wider.

![The part list collapsed to a strip, drawing in page mode](docs/screenshots/collapsed-list.png)

## Keyboard

| Key | Action |
| --- | --- |
| `Ctrl+O` / `Ctrl+Shift+O` | Open files / open folder |
| `Ctrl+K` | Find an open part |
| `Alt+→` / `Alt+←` | Next / previous tab |
| `Alt+W` | Close tab |
| `Ctrl+B` | Collapse / expand part list |
| `F5` / `Ctrl+R` | Reload changed drawings and models |
| `1` / `2` / `3` | Drawing / split / model |
| `C` / `X` / `N` | Mark OK / mark issue / next to check |
| `← →` `PgUp` `PgDn` `Home` `End` | Drawing pages |
| `S` / `P` | Scroll mode / page mode |
| `Ctrl+wheel`, `Ctrl+=` / `Ctrl+−` / `Ctrl+0` | Zoom drawing / reset to fit page |
| `R` / `I` | Rotate drawing / invert drawing colours |
| `F` / `0` / `E` | Fit model / iso view / edges on-off |
| `Ctrl+1` … `Ctrl+7` | Front, back, left, right, top, bottom, iso |
| Orientation cube | Click a face / edge / corner for that view, drag to orbit |
| `Ctrl+8` | Look straight at the selected face (normal to) |
| `M` / `Esc` | Inspect / clear selection |
| `← → ↑ ↓` (mouse over model) | Rotate model 15° (`Shift`: 90°) |

## Run from source

Requires Python 3 and Microsoft Edge (or any Chromium browser).

```bat
git clone https://github.com/patrickky-io/simple-pdf-step-viewer
cd simple-pdf-step-viewer
"Simple PDF STEP Viewer.cmd"
```

Alternatively, run `python launcher.py` (add `--browser` to open it in your default browser instead,
or `--port N` to use another port).

### Build the exe

```bat
python -m venv .venv
.venv\Scripts\python -m pip install pyinstaller pillow
.venv\Scripts\python packaging\build_exe.py
```

The result is `dist\SimplePdfStepViewer.exe`. `examples\make_examples.py` regenerates the demo parts (needs CadQuery and ReportLab).

## How it works

- `index.html`, `styles.css`, `app.js`: tabs, pairing, review, PDF view ([pdf.js](https://mozilla.github.io/pdf.js/))
- `step-viewer.js`: the 3D view ([three.js](https://threejs.org)), mouse styles, Inspect panel
- `viewcube.js`: the orientation cube
- `step-worker.js`: reads STEP / IGES in the background with OpenCascade ([occt-import-js](https://github.com/kovacsv/occt-import-js))
- `inspect.js`: rebuilds faces, edges and corners from the STEP's B-rep faces, then recognises planes, cylinders, cones, spheres, lines, circles and arcs for measuring
- `launcher.py`: the small local web server; `packaging/build_exe.py` bundles everything into one exe (icons from `packaging/make_icons.py`)

Bundled libraries (in `vendor/`, all offline):

- pdf.js 3.11 with its font data (Apache-2.0)
- three.js r170 (MIT)
- occt-import-js 0.0.23 (LGPL-2.1, OpenCascade)

## License

[MIT](LICENSE). The bundled libraries in `vendor/` keep their own licenses (see above).
Code signing policy: [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).
