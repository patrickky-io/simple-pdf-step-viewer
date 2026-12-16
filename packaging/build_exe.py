"""
Builds dist/SimplePdfStepViewer.exe: one file that contains the local server and
every app file (pdf.js, three.js, OpenCascade WASM included).

    python -m venv .venv
    .venv\\Scripts\\python -m pip install -r packaging\\requirements.txt
    .venv\\Scripts\\python packaging\\build_exe.py
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ICON = os.path.join(HERE, "icon.ico")
APP_FILES = ["index.html", "styles.css", "app.js", "step-viewer.js", "inspect.js", "viewcube.js", "step-worker.js",
             "manifest.webmanifest", "icons", "vendor"]
# The release workflow passes the tag (e.g. "v1.2.0") in APP_VERSION.
VERSION = tuple(int(x) for x in os.environ.get("APP_VERSION", "1.1.0").lstrip("v").split(".")[:3])

VERSION_INFO = """VSVersionInfo(
  ffi=FixedFileInfo(filevers={v}, prodvers={v}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'patrickky-io'),
      StringStruct('FileDescription', 'Simple PDF STEP Viewer'),
      StringStruct('FileVersion', '{s}'),
      StringStruct('InternalName', 'SimplePdfStepViewer'),
      StringStruct('OriginalFilename', 'SimplePdfStepViewer.exe'),
      StringStruct('ProductName', 'Simple PDF STEP Viewer'),
      StringStruct('ProductVersion', '{s}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
"""


def main():
    sys.path.insert(0, HERE)
    import make_icons
    make_icons.main()
    build = os.path.join(ROOT, "build")
    os.makedirs(build, exist_ok=True)
    vfile = os.path.join(build, "version_info.txt")
    with open(vfile, "w", encoding="utf-8") as f:
        f.write(VERSION_INFO.format(v=VERSION + (0,), s=".".join(map(str, VERSION))))
    sep = os.pathsep
    args = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--clean", "--onefile", "--windowed",
        "--name", "SimplePdfStepViewer",
        "--icon", ICON,
        "--version-file", vfile,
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
