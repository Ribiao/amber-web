"""Regenerate the committed Web and macOS icons from Amber Android's vector."""
import argparse
from pathlib import Path
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("android", type=Path, help="Amber Android repository")
parser.add_argument("--check", action="store_true", help="fail on drift without writing")
args = parser.parse_args()
res = args.android / "android/app/src/main/res"
attr = "{http://schemas.android.com/apk/res/android}"
colors = {"@color/" + c.attrib["name"]: c.text.strip()
          for name in ("gem", "colors")
          for c in ET.parse(res / f"values/{name}.xml").findall("color")}
gem = ET.parse(res / "drawable/amber_gem.xml").getroot()
if (gem.get(attr + "viewportWidth"), gem.get(attr + "viewportHeight")) != ("64", "64"):
    parser.error("review icon sizing for the new Android viewport")


def render(relative, launcher=False):
    svg = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", viewBox="0 0 64 64")
    group = svg
    if launcher:
        # The Mac tile supplies its own margin and mask, unlike Android adaptive icons.
        ET.SubElement(svg, "rect", x="6", y="6", width="52", height="52", rx="12",
                      fill=colors["@color/ic_launcher_background"])
        group = ET.SubElement(svg, "g", transform="translate(14 14) scale(0.5625)")
    for path in gem.findall("path"):
        ET.SubElement(group, "path", fill=colors[path.attrib[attr + "fillColor"]],
                      d=path.attrib[attr + "pathData"])
    ET.indent(svg)
    data = ET.tostring(svg, encoding="unicode") + "\n"
    target = root / "tunnel" / relative
    if args.check:
        if target.read_text() != data:
            parser.error(f"{relative} differs from the Android icon")
    else:
        target.write_text(data)


render("internal/desktop/ui/amber.svg")
render("cmd/amber-web/launcher.svg", launcher=True)
