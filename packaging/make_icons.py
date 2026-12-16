"""
Draws the app icon (a drawing sheet with a blue cube) and writes:
  icons/icon-32.png, icon-192.png, icon-512.png   (window, taskbar and app manifest)
  packaging/icon.ico                              (the exe's icon, 16-256 px)

    python packaging/make_icons.py      (needs Pillow)
"""
import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def draw(size=1024):
    s = size / 32  # the design is 32 x 32 units
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    P = lambda *pts: [(x * s, y * s) for x, y in pts]
    # drawing sheet with a folded corner and a few "lines"
    d.rounded_rectangle([2.5 * s, 1.5 * s, 20.5 * s, 26.5 * s], radius=2.6 * s, fill="#e5484d")
    d.polygon(P((15, 1.5), (20.5, 7), (15, 7)), fill="#b8343a")
    for y, w in ((11, 10), (15, 8), (19, 6)):
        d.rounded_rectangle([5.5 * s, y * s, (5.5 + w) * s, (y + 1.4) * s], radius=0.7 * s, fill="#ffffff")
    # isometric cube in front of it
    d.polygon(P((21, 12), (30, 16.5), (21, 21), (12, 16.5)), fill="#9cbcff")   # top
    d.polygon(P((12, 16.5), (21, 21), (21, 31), (12, 26.5)), fill="#1d4fc4")   # left
    d.polygon(P((21, 21), (30, 16.5), (30, 26.5), (21, 31)), fill="#2f6fed")   # right
    edge = (255, 255, 255, 120)
    d.line(P((12, 16.5), (21, 21), (30, 16.5)), fill=edge, width=max(1, int(0.35 * s)))
    d.line(P((21, 21), (21, 31)), fill=edge, width=max(1, int(0.35 * s)))
    return img


def main():
    big = draw()
    os.makedirs(os.path.join(ROOT, "icons"), exist_ok=True)
    for px in (32, 192, 512):
        big.resize((px, px), Image.LANCZOS).save(os.path.join(ROOT, "icons", f"icon-{px}.png"))
    big.resize((256, 256), Image.LANCZOS).save(
        os.path.join(HERE, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons written")


if __name__ == "__main__":
    main()
