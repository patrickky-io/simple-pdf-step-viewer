"""
Builds dist/SimplePdfStepViewer.exe: one file that contains the local server and
every app file (pdf.js, three.js, OpenCascade WASM included).

    python -m venv .venv
    .venv\\Scripts\\python -m pip install pyinstaller pillow
    .venv\\Scripts\\python packaging\\build_exe.py
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ICON = os.path.join(HERE, "icon.ico")
APP_FILES = ["index.html", "styles.css", "app.js", "step-viewer.js", "inspect.js", "step-worker.js", "vendor"]


def make_icon():
    """Draw the app icon (a drawing sheet with a blue cube) at several sizes."""
    from PIL import Image, ImageDraw

    s = 8  # the design is 32x32 units; draw at 256 px
    img = Image.new("RGBA", (32 * s, 32 * s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([3 * s, 2 * s, 21 * s, 26 * s], radius=3 * s, fill="#e5484d")
    for y in (8, 12, 16):
        d.rounded_rectangle([6 * s, y * s, 15 * s, y * s + s], radius=s // 2, fill="#ffffff")
    pts = lambda *p: [(x * s, y * s) for x, y in p]
    d.polygon(pts((20, 11), (29, 15.5), (20, 20), (11, 15.5)), fill="#8fb3ff")  # top
    d.polygon(pts((11, 15.5), (20, 20), (20, 30), (11, 25.5)), fill="#1d4fc4")  # left
    d.polygon(pts((20, 20), (29, 15.5), (29, 25.5), (20, 30)), fill="#2f6fed")  # right
    img.save(ICON, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


def main():
    if not os.path.exists(ICON):
        make_icon()
    sep = os.pathsep
    args = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--clean", "--onefile", "--windowed",
        "--name", "SimplePdfStepViewer",
        "--icon", ICON,
        "--distpath", os.path.join(ROOT, "dist"),
        "--workpath", os.path.join(ROOT, "build"),
        "--specpath", os.path.join(ROOT, "build"),
    ]
    for f in APP_FILES:
        src = os.path.join(ROOT, f)
        dest = f if os.path.isdir(src) else "."  # the destination is always a folder
        args += ["--add-data", f"{src}{sep}{dest}"]
    args.append(os.path.join(ROOT, "launcher.py"))
    subprocess.check_call(args)
    print("Built", os.path.join(ROOT, "dist", "SimplePdfStepViewer.exe"))


if __name__ == "__main__":
    main()
