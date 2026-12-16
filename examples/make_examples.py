"""
Generates the example parts in "examples/Demo project": STEP models (CadQuery) and
A3 drawings (hidden-line views from OpenCascade, drawn with ReportLab).

    uv venv --python 3.12 .cadenv
    uv pip install --python .cadenv cadquery reportlab
    .cadenv\\Scripts\\python examples\\make_examples.py

DP-102's drawing deliberately disagrees with its model (hole spacing 40 vs 45 mm)
so the review workflow has something to find.
"""
import math
import os

import cadquery as cq
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.HLRAlgo import HLRAlgo_Projector
from OCP.HLRBRep import HLRBRep_Algo, HLRBRep_HLRToShape
from reportlab.lib.colors import Color, black
from reportlab.lib.pagesizes import A3, landscape
from reportlab.pdfgen import canvas

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "Demo project")
GREY = Color(0.55, 0.55, 0.55)

# ---------------------------------------------------------------- parts
def base_plate():
    p = (cq.Workplane("XY").box(160, 100, 10).translate((0, 0, 5))
         .edges("|Z").fillet(8))
    p = p.faces(">Z").workplane().rect(140, 80, forConstruction=True).vertices().hole(8.4)
    p = p.faces(">Z").workplane().hole(30)
    p = p.faces(">Z").workplane().pushPoints([(-45, 0), (45, 0)]).cskHole(6.6, 12.6, 90)
    p = p.faces(">Z").edges("not %CIRCLE").chamfer(1)
    return p.val()


def angle_bracket():
    t = 6
    prof = (cq.Workplane("XZ").polyline([(0, 0), (60, 0), (60, t), (t, t), (t, 50), (0, 50)]).close()
            .extrude(-80))
    prof = prof.edges("|Y").edges(cq.selectors.NearestToPointSelector((t, 40, t))).fillet(6)
    prof = prof.faces("<Z").workplane(centerOption="CenterOfBoundBox").pushPoints([(8, -22.5), (8, 22.5)]).hole(6.6)
    prof = (prof.faces("<X").workplane(centerOption="CenterOfBoundBox")
            .center(0, 5).slot2D(20, 6.6, 0).cutThruAll())
    return prof.val()


def spacer():
    s = cq.Workplane("XY").circle(15).extrude(20)
    s = s.faces(">Z").workplane().hole(10.5)
    s = s.edges("%CIRCLE").chamfer(1)
    return s.val()


def motor_mount():
    m = cq.Workplane("XY").box(100, 80, 8).translate((0, 0, 4)).edges("|Z").fillet(5)
    m = m.faces(">Z").workplane().hole(22)
    m = m.faces(">Z").workplane().rect(31, 31, forConstruction=True).vertices().hole(3.4)
    m = (m.faces(">Z").workplane().pushPoints([(-38, 0), (38, 0)])
         .slot2D(18, 5.5, 90).cutThruAll())
    m = m.faces(">Z").edges("%CIRCLE").chamfer(0.5)
    return m.val()


# ---------------------------------------------------------------- hidden-line views
def project(shape, n, x):
    algo = HLRBRep_Algo()
    algo.Add(shape.wrapped)
    algo.Projector(HLRAlgo_Projector(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(*n), gp_Dir(*x))))
    algo.Update()
    algo.Hide()
    h = HLRBRep_HLRToShape(algo)
    def polylines(comp):
        if comp is None or comp.IsNull():
            return []
        out = []
        for e in cq.Shape.cast(comp).Edges():
            k = 2 if e.geomType() == "LINE" else max(8, int(e.Length() / 1.5))
            pts = [e.positionAt(i / (k - 1)) for i in range(k)]
            out.append([(p.x, p.y) for p in pts])
        return out
    vis = polylines(h.VCompound()) + polylines(h.OutLineVCompound())
    hid = polylines(h.HCompound()) + polylines(h.OutLineHCompound())
    xs = [x for l in vis for x, _ in l]; ys = [y for l in vis for _, y in l]
    return {"vis": vis, "hid": hid, "box": (min(xs), min(ys), max(xs), max(ys))}


VIEWS = {  # direction towards the viewer, screen-right direction
    "FRONT": ((0, -1, 0), (1, 0, 0)),
    "TOP": ((0, 0, 1), (1, 0, 0)),
    "RIGHT": ((1, 0, 0), (0, 1, 0)),
    "ISO": ((1 / math.sqrt(3), -1 / math.sqrt(3), 1 / math.sqrt(3)), (1 / math.sqrt(2), 1 / math.sqrt(2), 0)),
}


class Sheet:
    MM = 72 / 25.4

    def __init__(self, path, number, title, material, scale, notes):
        self.c = canvas.Canvas(path, pagesize=landscape(A3))
        self.c.setTitle(f"{number} {title}")
        self.c.setAuthor("Simple PDF STEP Viewer demo")
        self.number, self.title, self.material, self.scale, self.notes = number, title, material, scale, notes
        self.frame()

    def mm(self, v):
        return v * self.MM

    def frame(self):
        c, m = self.c, self.mm
        W, H = 420, 297
        c.setLineWidth(0.7)
        c.rect(m(10), m(10), m(W - 20), m(H - 20))
        # zone labels
        c.setFont("Helvetica", 7)
        for i in range(8):
            x = 10 + (W - 20) * (i + 0.5) / 8
            c.drawCentredString(m(x), m(H - 8.5), str(i + 1)); c.drawCentredString(m(x), m(5.5), str(i + 1))
        for i, L in enumerate("FEDCBA"):
            y = 10 + (H - 20) * (i + 0.5) / 6
            c.drawCentredString(m(6), m(y), L); c.drawCentredString(m(W - 6), m(y), L)
        # title block
        x0, y0, w, h = W - 10 - 150, 10, 150, 42
        c.setLineWidth(0.6)
        c.rect(m(x0), m(y0), m(w), m(h))
        for yy in (y0 + 14, y0 + 28):
            c.line(m(x0), m(yy), m(x0 + w), m(yy))
        c.line(m(x0 + 95), m(y0), m(x0 + 95), m(y0 + 28))
        c.setFont("Helvetica-Bold", 15); c.drawString(m(x0 + 4), m(y0 + 32), f"{self.number}  {self.title}")
        c.setFont("Helvetica", 7.5); c.setFillColor(GREY)
        c.drawString(m(x0 + 4), m(y0 + 23.5), "MATERIAL"); c.drawString(m(x0 + 99), m(y0 + 23.5), "SCALE")
        c.drawString(m(x0 + 4), m(y0 + 9.5), "UNITS / TOLERANCES"); c.drawString(m(x0 + 99), m(y0 + 9.5), "SHEET")
        c.setFillColor(black); c.setFont("Helvetica", 10)
        c.drawString(m(x0 + 4), m(y0 + 17), self.material); c.drawString(m(x0 + 99), m(y0 + 17), self.scale)
        c.drawString(m(x0 + 4), m(y0 + 3), "mm   ±0.2 unless noted"); c.drawString(m(x0 + 99), m(y0 + 3), "1 / 1   DEMO PART")
        # notes
        c.setFont("Helvetica-Bold", 9); c.drawString(m(16), m(52), "NOTES")
        c.setFont("Helvetica", 8.5)
        for i, n in enumerate(self.notes):
            c.drawString(m(16), m(46 - i * 5), f"{i + 1}. {n}")

    def view(self, v, name, ox, oy, s, label=True, label_gap=9):
        """Draw a projected view with its bounding-box centre at (ox, oy) mm, scale s."""
        c, m = self.c, self.mm
        bx0, by0, bx1, by1 = v["box"]
        cx, cy = (bx0 + bx1) / 2, (by0 + by1) / 2
        tr = lambda x, y: (m(ox + (x - cx) * s), m(oy + (y - cy) * s))
        c.setStrokeColor(GREY); c.setLineWidth(0.35); c.setDash(3, 2)
        for l in v["hid"]:
            self._poly([tr(*p) for p in l])
        c.setDash(); c.setStrokeColor(black); c.setLineWidth(0.7)
        for l in v["vis"]:
            self._poly([tr(*p) for p in l])
        if label:
            c.setFont("Helvetica-Bold", 8); c.setFillColor(black)
            c.drawCentredString(m(ox), m(oy - (by1 - by0) * s / 2 - label_gap), name)
        # returns a model->sheet(mm) mapper for dimensions
        return lambda x, y: (ox + (x - cx) * s, oy + (y - cy) * s)

    def _poly(self, pts):
        p = self.c.beginPath()
        p.moveTo(*pts[0])
        for q in pts[1:]:
            p.lineTo(*q)
        self.c.drawPath(p, stroke=1, fill=0)

    # dimensions (coordinates in sheet mm)
    def _arrow(self, x, y, dx, dy):
        c, m = self.c, self.mm
        L = math.hypot(dx, dy) or 1
        ux, uy = dx / L, dy / L
        a, w = 3, 1
        p = c.beginPath()
        p.moveTo(m(x), m(y)); p.lineTo(m(x - ux * a - uy * w), m(y - uy * a + ux * w)); p.lineTo(m(x - ux * a + uy * w), m(y - uy * a - ux * w)); p.close()
        c.drawPath(p, stroke=0, fill=1)

    def dim_h(self, p1, p2, y, text):
        c, m = self.c, self.mm
        c.setLineWidth(0.3); c.setStrokeColor(black); c.setFillColor(black)
        for p in (p1, p2):
            c.line(m(p[0]), m(p[1] + (1.5 if y > p[1] else -1.5)), m(p[0]), m(y + (1.5 if y > p[1] else -1.5)))
        c.line(m(p1[0]), m(y), m(p2[0]), m(y))
        self._arrow(p1[0], y, -1, 0); self._arrow(p2[0], y, 1, 0)
        c.setFont("Helvetica", 9); c.drawCentredString(m((p1[0] + p2[0]) / 2), m(y + 1.2), text)

    def dim_v(self, p1, p2, x, text):
        c, m = self.c, self.mm
        c.setLineWidth(0.3)
        for p in (p1, p2):
            c.line(m(p[0] + (1.5 if x > p[0] else -1.5)), m(p[1]), m(x + (1.5 if x > p[0] else -1.5)), m(p[1]))
        c.line(m(x), m(p1[1]), m(x), m(p2[1]))
        self._arrow(x, p1[1], 0, -1); self._arrow(x, p2[1], 0, 1)
        c.saveState(); c.translate(m(x - 1.2), m((p1[1] + p2[1]) / 2)); c.rotate(90)
        c.setFont("Helvetica", 9); c.drawCentredString(0, 0, text); c.restoreState()

    def leader(self, p, q, text, right=None):
        c, m = self.c, self.mm
        c.setLineWidth(0.3)
        c.line(m(p[0]), m(p[1]), m(q[0]), m(q[1]))
        self._arrow(p[0], p[1], p[0] - q[0], p[1] - q[1])
        right = q[0] >= p[0] if right is None else right
        w = c.stringWidth(text, "Helvetica", 9) / self.MM + 2
        end = q[0] + (w if right else -w)
        c.line(m(q[0]), m(q[1]), m(end), m(q[1]))
        c.setFont("Helvetica", 9)
        if right:
            c.drawString(m(q[0] + 1), m(q[1] + 1.2), text)
        else:
            c.drawRightString(m(q[0] - 1), m(q[1] + 1.2), text)

    def save(self):
        self.c.showPage(); self.c.save()


def standard_views(sheet, shape, s, front_at=(120, 120), gap=36):
    v = {k: project(shape, *d) for k, d in VIEWS.items()}
    fw = (v["FRONT"]["box"][2] - v["FRONT"]["box"][0]) * s
    fh = (v["FRONT"]["box"][3] - v["FRONT"]["box"][1]) * s
    th = (v["TOP"]["box"][3] - v["TOP"]["box"][1]) * s
    rw = (v["RIGHT"]["box"][2] - v["RIGHT"]["box"][0]) * s
    fx, fy = front_at
    F = sheet.view(v["FRONT"], "FRONT", fx, fy, s, label_gap=17)
    T = sheet.view(v["TOP"], "TOP", fx, fy + fh / 2 + gap + th / 2, s, label_gap=25)
    R = sheet.view(v["RIGHT"], "RIGHT", fx + fw / 2 + 28 + rw / 2, fy, s, label_gap=17)
    sheet.view(v["ISO"], "ISOMETRIC", 330, 200, s * 0.8)
    return F, T, R


# ---------------------------------------------------------------- export
def export_step(shape, path, color):
    assy = cq.Assembly(name=os.path.splitext(os.path.basename(path))[0])
    assy.add(shape, name="body", color=cq.Color(*color))
    assy.save(path, exportType="STEP")


def main():
    os.makedirs(OUT, exist_ok=True)
    alu = (0.74, 0.78, 0.84)

    # DP-101 Base plate --------------------------------------------------
    bp = base_plate()
    export_step(bp, os.path.join(OUT, "dp-101_base_plate.step"), alu)
    sh = Sheet(os.path.join(OUT, "DP-101 Base Plate Drawing.pdf"), "DP-101", "BASE PLATE", "AL 6061-T6", "1:1",
               ["Break all sharp edges 0.2-0.5.", "Outer top edges chamfer 1 x 45°.", "Anodize clear."])
    F, T, R = standard_views(sh, bp, 1.0, front_at=(110, 95))
    sh.dim_h(T(-80, 50), T(80, 50), T(0, 50)[1] + 10, "160")
    sh.dim_v(T(-80, -50), T(-80, 50), T(-80, 0)[0] - 10, "100")
    sh.dim_h(T(-70, -40), T(70, -40), T(0, -50)[1] - 8, "140")
    sh.dim_v(T(70, -40), T(70, 40), T(80, 0)[0] + 9, "80")
    sh.leader(T(70 + 3, 40 + 3), (T(80, 50)[0] + 8, T(80, 50)[1] + 22), "4x Ø8.4 THRU", right=True)
    sh.leader(T(10.6, 10.6), (T(30, 50)[0], T(30, 50)[1] + 20), "Ø30 THRU", right=True)
    sh.leader(T(-45 - 4.4, 4.4), (T(-45, 50)[0], T(-45, 50)[1] + 20), "2x Ø6.6 THRU, CSK Ø12.6 x 90°", right=False)
    sh.dim_h(T(-45, 0), T(45, 0), T(0, -50)[1] - 17, "90")
    sh.dim_v(F(80, 0), F(80, 10), F(80, 0)[0] + 9, "10")
    sh.leader(T(80 - 2.3, -50 + 2.3), (T(80, -50)[0] + 10, T(80, -50)[1] - 6), "4x R8", right=True)
    sh.save()

    # DP-102 Angle bracket (drawing says 40, model has 45: a deliberate mistake) --------
    ab = angle_bracket()
    export_step(ab, os.path.join(OUT, "DP-102 Angle Bracket.stp"), (0.46, 0.52, 0.60))
    sh = Sheet(os.path.join(OUT, "DP-102 Angle Bracket v2.pdf"), "DP-102", "ANGLE BRACKET", "S235 STEEL 6 mm", "1:1",
               ["Inside bend radius R6.", "Powder coat black RAL 9005.", "Hole spacing per assembly DP-100."])
    v = {k: project(ab, *d) for k, d in VIEWS.items()}
    sc = 1.25
    F = sh.view(v["FRONT"], "FRONT", 95, 100, sc, label_gap=17)
    T = sh.view(v["TOP"], "TOP", 95, 100 + 25 * sc + 34 + 40 * sc, sc, label_gap=17)
    R = sh.view(v["RIGHT"], "RIGHT", 95 + 30 * sc + 28 + 40 * sc, 100, sc, label_gap=17)
    sh.view(v["ISO"], "ISOMETRIC", 330, 200, 1.1)
    bb = ab.BoundingBox()
    holes = sorted({(round(f.Center().x, 3), round(f.Center().y, 3)) for f in ab.Faces()
                    if f.geomType() == "CYLINDER" and abs(f.Center().z - 3) < 0.5}, key=lambda h: h[1])
    slot = [f.Center() for f in ab.Faces() if f.geomType() == "CYLINDER" and f.Center().x < 7 and f.Center().z > 10]
    sy = sum(c.y for c in slot) / len(slot); sz = sum(c.z for c in slot) / len(slot)
    sh.dim_h(F(bb.xmin, bb.zmin), F(bb.xmax, bb.zmin), F(0, bb.zmin)[1] - 10, "60")
    sh.dim_v(F(bb.xmin, bb.zmin), F(bb.xmin, bb.zmax), F(bb.xmin, 0)[0] - 10, "50")
    sh.dim_v(T(bb.xmax, bb.ymin), T(bb.xmax, bb.ymax), T(bb.xmax, 0)[0] + 22, "80")
    (hx, hy0), (_, hy1) = holes[0], holes[-1]
    sh.dim_v(T(hx, hy0), T(hx, hy1), T(bb.xmax, 0)[0] + 10, "40")  # the model says 45: deliberate mistake
    sh.leader(T(hx + 2.3, hy1 + 2.3), (T(bb.xmax, bb.ymax)[0] - 4, T(bb.xmax, bb.ymax)[1] + 10), "2x Ø6.6 THRU", right=True)
    sh.leader(R(sy + 10, sz + 3.3), (R(bb.ymax, bb.zmax)[0] + 4, R(bb.ymax, bb.zmax)[1] + 8), "SLOT 26 x 6.6", right=True)
    sh.leader(F(bb.xmin + 6 + 1.8, bb.zmin + 6 + 1.8), (F(bb.xmin + 6, 0)[0] + 18, F(0, bb.zmin + 6)[1] + 25), "R6", right=True)
    sh.save()

    # DP-103 Spacer --------------------------------------------------------
    sp = spacer()
    export_step(sp, os.path.join(OUT, "DP-103 Spacer.step"), (0.80, 0.62, 0.30))
    sh = Sheet(os.path.join(OUT, "DP-103 Spacer.pdf"), "DP-103", "SPACER", "BRASS CW614N", "2:1",
               ["Chamfer all edges 1 x 45°.", "Qty 4 per assembly."])
    F, T, R = standard_views(sh, sp, 2.0, front_at=(110, 110), gap=25)
    sh.dim_h(F(-15, 0), F(15, 0), F(0, 0)[1] - 10, "Ø30")
    sh.dim_v(F(15, 0), F(15, 20), F(15, 0)[0] + 10, "20")
    sh.leader(T(5.25 * 0.7, 5.25 * 0.7), (T(15, 15)[0] + 12, T(15, 15)[1] + 12), "Ø10.5 THRU")
    sh.save()

    # DP-104 Motor mount ---------------------------------------------------
    mm_ = motor_mount()
    export_step(mm_, os.path.join(OUT, "DP-104-Motor-Mount.step"), alu)
    sh = Sheet(os.path.join(OUT, "DP-104 Motor Mount DWG.pdf"), "DP-104", "MOTOR MOUNT", "AL 5083", "1:1",
               ["Fits NEMA 17 motor.", "Slots allow ±6.25 mm belt tension adjustment.", "Deburr all holes."])
    F, T, R = standard_views(sh, mm_, 1.2, front_at=(105, 100))
    sh.dim_h(T(-50, 40), T(50, 40), T(0, 40)[1] + 10, "100")
    sh.dim_v(T(-50, -40), T(-50, 40), T(-50, 0)[0] - 10, "80")
    sh.dim_h(T(-15.5, -15.5), T(15.5, -15.5), T(0, -40)[1] - 8, "31")
    sh.dim_h(T(-38, 0), T(38, 0), T(0, -40)[1] - 17, "76")
    sh.leader(T(7.8, 7.8), (T(30, 40)[0], T(30, 40)[1] + 8), "Ø22 THRU")
    sh.leader(T(15.5 + 1.2, 15.5 + 1.2), (T(50, 40)[0] + 6, T(50, 40)[1] + 18), "4x Ø3.4 THRU")
    sh.leader(T(-38 - 2.75, 6), (T(-50, 40)[0] - 6, T(-50, 40)[1] + 18), "2x SLOT 18 x 5.5")
    sh.dim_v(F(50, 0), F(50, 8), F(50, 0)[0] + 9, "8")
    sh.save()

    # DP-105 Cover: drawing only (its model is missing from the folder) ------
    cv = cq.Workplane("XY").box(120, 70, 2).edges("|Z").fillet(4).faces(">Z").workplane() \
        .rect(104, 54, forConstruction=True).vertices().hole(3.4).val()
    sh = Sheet(os.path.join(OUT, "DP-105 Cover Plate.pdf"), "DP-105", "COVER PLATE", "PC 2 mm CLEAR", "1:1",
               ["Laser cut.", "Protective film on both sides."])
    F, T, R = standard_views(sh, cv, 1.2, front_at=(105, 100))
    sh.dim_h(T(-60, 35), T(60, 35), T(0, 35)[1] + 10, "120")
    sh.dim_v(T(-60, -35), T(-60, 35), T(-60, 0)[0] - 10, "70")
    sh.leader(T(52 + 1.2, 27 + 1.2), (T(60, 35)[0] + 6, T(60, 35)[1] + 14), "4x Ø3.4 THRU")
    sh.save()
    print("Wrote", sorted(os.listdir(OUT)))


if __name__ == "__main__":
    main()
