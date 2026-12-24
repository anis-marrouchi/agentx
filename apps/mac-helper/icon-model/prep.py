"""Step 1: draw the icon sets as 96 px pictures.  prep.py WORKDIR

Downloads the packages below into WORKDIR/dl, then writes WORKDIR/data.npz.
Needs numpy, pillow and rsvg-convert.
The packages are read as data; nothing in them is run.
"""
import io, os, pathlib, random, re, subprocess, sys, tarfile, urllib.request
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from classes import C

# name: npm package, version, licence, folders. TRAIN sets teach the model;
# the others are only ever used to test it.
SETS = {
    "tabler": ("@tabler/icons", "3.62.0", "MIT", ["icons/outline", "icons/filled"]),
    "phosphor": ("@phosphor-icons/core", "2.1.1", "MIT", ["assets/regular", "assets/bold", "assets/fill", "assets/light"]),
    "bootstrap": ("bootstrap-icons", "1.13.2", "MIT", ["icons"]),
    "fluent": ("@fluentui/svg-icons", "1.1.348", "MIT", ["icons"]),
    "material": ("@material-design-icons/svg", "0.14.15", "Apache-2.0", ["filled", "outlined", "round", "sharp"]),
    "heroicons": ("heroicons", "2.2.0", "MIT", ["24/outline", "24/solid", "16/solid"]),
    "ionicons": ("ionicons", "8.1.1", "MIT", ["dist/svg"]),
    "codicons": ("@vscode/codicons", "0.0.46-24", "CC-BY-4.0", ["src/icons"]),
    "feather": ("feather-icons", "4.29.2", "MIT", ["dist/icons"]),
}
TRAIN = ("tabler", "phosphor", "bootstrap", "fluent", "material", "text")
SUFFIX = re.compile(r"(-(fill|filled|bold|light|thin|outline|sharp|regular|round|compact))+$")
FONTS = ["Helvetica.ttc", "HelveticaNeue.ttc", "Menlo.ttc", "Times.ttc", "Avenir.ttc", "SFNS.ttf", "Courier.ttc", "Geneva.ttf"]


def fetch(root, name):
    package, version, _, _ = SETS[name]
    to = root / "dl" / name
    if (to / "package").exists():
        return
    to.mkdir(parents=True, exist_ok=True)
    url = f"https://registry.npmjs.org/{package}/-/{package.split('/')[-1]}-{version}.tgz"
    with urllib.request.urlopen(url) as r, tarfile.open(fileobj=io.BytesIO(r.read())) as t:
        t.extractall(to, filter="data")


def plain(name, file):
    n = file[:-4].replace("_", "-").lower()
    if name == "fluent":
        m = re.match(r"(.+)-(\d+)-(regular|filled)$", n)
        return m[1] if m and m[2] in ("16", "20", "24") else None
    return SUFFIX.sub("", n)


def draw(path):
    png = subprocess.run(["rsvg-convert", "-w", "96", "-h", "96", "--keep-aspect-ratio", path], capture_output=True).stdout
    try:
        a = np.asarray(Image.open(io.BytesIO(png)).convert("RGBA"))[..., 3]
    except Exception:
        return None
    if a.max() < 50:
        return None
    out = np.zeros((96, 96), np.uint8)
    out[: a.shape[0], : a.shape[1]] = a[:96, :96]
    return out


def text(count):
    """Letters, digits and short words: what a window is mostly made of, and never an icon."""
    fonts = [p for p in (pathlib.Path("/System/Library/Fonts") / f for f in FONTS) if p.exists()]
    words = "the of to in is on for it Edit Open Save File View Help OK No Yes All New Tab Run Go Mon Tue 12 31 7 100% € $ # & @ V R D fi ll".split()
    letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNPQRSTUVWYZ0123456789&%$#@éàçا بمن"
    out = []
    while len(out) < count:
        s = random.choice(words) if random.random() < 0.45 else "".join(random.choice(letters) for _ in range(random.choice([1, 1, 1, 2, 3])))
        # Letters that are the icon: x is "close", < and > are arrows.
        if s.strip().lower() in ("", "x"):
            continue
        im = Image.new("L", (96, 96))
        font = ImageFont.truetype(str(random.choice(fonts)), random.choice([30, 44, 60, 80]))
        ImageDraw.Draw(im).text((48, 48), s, fill=255, font=font, anchor="mm")
        a = np.asarray(im)
        if a.max() > 50:
            out.append(a)
    return out


def main(root):
    random.seed(1)
    with ThreadPoolExecutor(4) as ex:
        list(ex.map(lambda n: fetch(root, n), SETS))
    stems = {w for v in C.values() for n in v for w in n.split("-") if len(w) > 2}
    rows = []
    for name, (_, _, _, folders) in SETS.items():
        others = []
        for folder in folders:
            at = root / "dl" / name / "package" / folder
            for file in sorted(os.listdir(at)):
                n = plain(name, file) if file.endswith(".svg") else None
                if not n:
                    continue
                known = next((k for k, v in C.items() if n in v), None)
                if known:
                    rows.append((name, known, str(at / file)))
                # An icon close to a known one ("star-half") teaches nothing clear: left out.
                elif not set(n.split("-")) & stems:
                    others.append((name, "other", str(at / file)))
        random.shuffle(others)
        rows += others[: 900 if name in TRAIN else 250]
    with ThreadPoolExecutor(6) as ex:
        pics = list(ex.map(lambda r: draw(r[2]), rows))
    keep = [i for i, p in enumerate(pics) if p is not None]
    names = sorted(C) + ["other"]
    words = text(3000)
    np.savez_compressed(
        root / "data.npz",
        x=np.stack([pics[i] for i in keep] + words),
        y=np.array([names.index(rows[i][1]) for i in keep] + [names.index("other")] * len(words)),
        s=np.array([rows[i][0] for i in keep] + ["text"] * len(words)),
        names=np.array(names),
    )
    print(len(keep), "icons,", len(words), "bits of text,", len(names), "names")


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]).resolve())
