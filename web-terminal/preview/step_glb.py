"""Export a single, uncolored STEP review mesh using FreeCAD's Python."""
import argparse
import json
from pathlib import Path
import struct
import tempfile


def encode(shape):
    import MeshPart
    mesh = MeshPart.meshFromShape(Shape=shape, LinearDeflection=0.2,
                                  AngularDeflection=0.45, Relative=False)
    if not mesh.CountFacets:
        raise ValueError("STEP contains no faces")
    if (mesh.CountPoints + mesh.CountFacets) * 12 + 4096 > 48 * 1024**2:
        raise ValueError("Preview exceeds 48 MiB. Export a simplified STEP.")
    points, faces = mesh.Topology
    # FreeCAD uses millimeters, Z up. glTF uses meters, Y up.
    xyz = [(v.x / 1000, v.z / 1000, -v.y / 1000) for v in points]
    positions = b"".join(struct.pack("<3f", *p) for p in xyz)
    indices = b"".join(struct.pack("<3I", *f) for f in faces)
    size = len(positions) + len(indices)
    scene = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [0.44, 0.54, 0.66, 1],
                                                 "metallicFactor": 0.08, "roughnessFactor": 0.62}}],
        "buffers": [{"byteLength": size}],
        "bufferViews": [{"buffer": 0, "byteLength": len(positions)},
                        {"buffer": 0, "byteOffset": len(positions), "byteLength": len(indices)}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(xyz), "type": "VEC3",
                       "min": list(map(min, zip(*xyz))), "max": list(map(max, zip(*xyz)))},
                      {"bufferView": 1, "componentType": 5125, "count": len(faces)*3, "type": "SCALAR"}],
    }
    doc = json.dumps(scene).encode()
    doc += b" " * (-len(doc) % 4)
    header = struct.pack("<4sIII4s", b"glTF", 2, 28 + len(doc) + size, len(doc), b"JSON")
    return header + doc + struct.pack("<I4s", size, b"BIN\0") + positions + indices


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--replace", action="store_true", help="replace an existing GLB")
    args = parser.parse_args()
    src = args.source
    if src.suffix.lower() not in (".step", ".stp") or not src.is_file():
        parser.error("expected an existing .step or .stp")
    dest = src.with_suffix(".glb")
    if dest.exists() and not args.replace:
        parser.error(f"{dest} exists. Use --replace to refresh it.")
    import FreeCAD  # Initialize the FreeCAD runtime before Part and MeshPart.
    import Part
    before = src.stat().st_mtime_ns
    data = encode(Part.read(str(src)))
    if before != src.stat().st_mtime_ns:
        parser.error("STEP changed during export. Please retry.")
    if args.replace:
        with tempfile.TemporaryDirectory(dir=src.parent) as tmp:
            out = Path(tmp) / dest.name
            out.write_bytes(data)
            out.replace(dest)
    else:
        with dest.open("xb") as out:
            out.write(data)
    print(dest.absolute())


if __name__ == "__main__":
    main()
