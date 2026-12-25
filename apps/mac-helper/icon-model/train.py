"""Step 2: train, test on icon sets it never saw, write the weights.

    train.py WORKDIR SECONDS ../Resources/icons.bin

Needs torch and numpy, and WORKDIR/data.npz from prep.py. Also writes
../Tests/Capture/icon-sample.bin, which holds the Swift copy to the same
answers.
"""
import json, pathlib, sys, time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from prep import TRAIN

SIDE, FIRST = 48, 32
BLOCKS = [(32, 64, 2), (64, 64, 1), (64, 128, 2), (128, 128, 1), (128, 192, 2), (192, 192, 1), (192, 256, 1)]


def canon(x):
    """The icon alone, trimmed, squared, 0..1, SIDE px. IconNet.canon does the same in Swift."""
    b, _, h, w = x.shape
    x = x / x.amax((1, 2, 3), keepdim=True).clamp(min=0.05)
    on = x[:, 0] > 0.25
    at = torch.arange(h, device=x.device).float()

    def span(line):
        lo, hi = torch.where(line, at, 1e3).amin(1), (line * (at + 1)).amax(1)
        none = hi <= lo
        return torch.where(none, 0.0, lo), torch.where(none, float(h), hi)

    y0, y1 = span(on.any(2))
    x0, x1 = span(on.any(1))
    s = torch.maximum(y1 - y0, x1 - x0) * 1.08 / h
    cy, cx, z = (y0 + y1) / h - 1, (x0 + x1) / w - 1, torch.zeros_like(s)
    th = torch.stack([torch.stack([s, z, cx], 1), torch.stack([z, s, cy], 1)], 1)
    return F.grid_sample(x, F.affine_grid(th, (b, 1, SIDE, SIDE), align_corners=False), align_corners=False)


def screen(x):
    """Icons as a screen shows them: small, a little off, on a disc or tile, half filled, cut."""
    b, d = x.shape[0], x.device
    r = lambda *s: torch.rand(*s, device=d)
    px = int(torch.randint(14, 65, (1,)))
    a, sc, asp = (r(b) - 0.5) * 0.14, 1 / (0.55 + 0.35 * r(b)), 1 + (r(b) - 0.5) * 0.12
    th = torch.stack([
        torch.stack([sc * a.cos(), -sc * a.sin() * asp, (r(b) - 0.5) * 0.3], 1),
        torch.stack([sc * a.sin(), sc * a.cos() * asp, (r(b) - 0.5) * 0.3], 1)], 1)
    x = F.grid_sample(x, F.affine_grid(th, (b, 1, 96, 96), align_corners=False), align_corners=False)
    # An outline with its inside painted a second colour.
    ink = x > 0.5
    inside = (ink.cummax(2)[0] & ink.flip(2).cummax(2)[0].flip(2) & ink.cummax(3)[0] & ink.flip(3).cummax(3)[0].flip(3)).float()
    x = torch.where(r(b, 1, 1, 1) < 0.12, torch.maximum(x, inside * (0.1 + 0.8 * r(b, 1, 1, 1))), x)
    line = torch.linspace(-1, 1, 96, device=d)
    yy, xx = torch.meshgrid(line, line, indexing="ij")
    p = 2 + 6 * r(b, 1, 1, 1)
    n = (xx.abs() ** p + yy.abs() ** p) ** (1 / p)
    shape, ring = (n < 0.93).float(), ((n < 0.93) & (n > 0.88)).float()
    k, lvl = r(b, 1, 1, 1), 0.12 + 0.5 * r(b, 1, 1, 1)
    x = torch.where(k < 0.12, shape * (1 - x), torch.where(k < 0.22, (ring + x).clamp(max=1),
        torch.where(k < 0.34, (shape * lvl + x * (1 - lvl)).clamp(max=1), x)))
    x = F.interpolate(F.avg_pool2d(x, max(1, round(96 / px))), size=(px, px), mode="bilinear")
    return canon((x + (r(*x.shape) - 0.5) * 0.08 * r(b, 1, 1, 1)).clamp(0, 1))


def block(i, o, s):
    return [nn.Conv2d(i, i, 3, s, 1, groups=i, bias=False), nn.BatchNorm2d(i), nn.ReLU(),
            nn.Conv2d(i, o, 1, bias=False), nn.BatchNorm2d(o), nn.ReLU()]


def network(names):
    layers = [nn.Conv2d(1, FIRST, 3, 2, 1, bias=False), nn.BatchNorm2d(FIRST), nn.ReLU()]
    for b in BLOCKS:
        layers += block(*b)
    return nn.Sequential(*layers, nn.AdaptiveAvgPool2d(1), nn.Flatten(), nn.Dropout(0.2), nn.Linear(BLOCKS[-1][1], names))


def export(net, names, to):
    """One JSON line, then half floats: each layer's weights, then its biases, batch norm folded in."""
    out, mods = [], list(net)
    for m, bn in zip(mods, mods[1:]):
        if isinstance(m, nn.Conv2d):
            g = bn.weight / (bn.running_var + bn.eps).sqrt()
            out += [(m.weight * g[:, None, None, None]).flatten(), bn.bias - bn.running_mean * g]
    out += [mods[-1].weight.flatten(), mods[-1].bias]
    head = json.dumps({"names": names, "first": FIRST, "blocks": BLOCKS}, separators=(",", ":"))
    to.write_bytes(head.encode() + b"\n" + torch.cat(out).detach().numpy().astype("<f2").tobytes())


def main(root, seconds, to):
    d = np.load(root / "data.npz")
    names, sets = [str(n) for n in d["names"]], d["s"]
    x, y = torch.tensor(d["x"]).float().div(255)[:, None], torch.tensor(d["y"])
    seen, other = torch.tensor(np.isin(sets, TRAIN)), names.index("other")
    dev = "mps" if torch.backends.mps.is_available() else "cpu"
    torch.manual_seed(7)
    xt, yt = torch.cat([screen(x[~seen]) for _ in range(6)]), y[~seen].repeat(6)
    net = network(len(names)).to(dev)
    xx, yy = x[seen].to(dev), y[seen].to(dev)
    # Rare names are drawn more often; "other" is large and drawn often too.
    pick = (1 / torch.bincount(y[seen], minlength=len(names)).float().clamp(min=1).sqrt())[y[seen]]
    pick[y[seen] == other] *= 3
    opt = torch.optim.AdamW(net.parameters(), 4e-3, weight_decay=0.02)
    began, it = time.time(), 0
    while (t := time.time() - began) < seconds:
        for q in opt.param_groups:
            q["lr"] = 4e-3 * min(1, it / 100 + 0.01) * (0.5 + 0.5 * np.cos(np.pi * min(1, t / seconds)))
        i = torch.multinomial(pick, 256, replacement=True).to(dev)
        loss = F.cross_entropy(net(screen(xx[i])), yy[i], label_smoothing=0.05)
        opt.zero_grad(); loss.backward(); opt.step(); it += 1
        if it % 500 == 0:
            print(it, round(t), round(loss.item(), 3), flush=True)
    net.eval().cpu()
    export(net, names, to)
    with torch.no_grad():
        p = torch.cat([net(b).softmax(1) for b in xt.split(512)])
    # Eight test pictures with the answers, for the Swift tests.
    at = torch.arange(0, len(xt), len(xt) // 8)[:8]
    sample = pathlib.Path(__file__).resolve().parent.parent / "Tests/Capture/icon-sample.bin"
    sample.write_bytes(np.concatenate([np.concatenate([xt[i].flatten().numpy(), p[i].numpy()]) for i in at]).astype("<f4").tobytes())
    c, k = p.max(1)
    known = yt != other
    print(f"steps {it}; right first time {(k == yt)[known].float().mean():.3f}; unknown icons kept unknown {(k == yt)[~known].float().mean():.3f}")
    for th in (0.5, 0.6, 0.7, 0.8, 0.9, 0.95):
        say = (k != other) & (c >= th)
        print(f"at {th}: right {((k == yt) & say)[known].float().mean():.3f}, wrong {((k != yt) & say)[known].float().mean():.3f}, unknown given a name {say[~known].float().mean():.3f}")
    low = sorted((round(((k == j) & (c >= 0.8))[yt == j].float().mean().item(), 2), names[j]) for j in range(len(names) - 1) if (yt == j).any())
    print("weakest at 0.8:", low[:20])


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]).resolve(), float(sys.argv[2]), pathlib.Path(sys.argv[3]).resolve())
