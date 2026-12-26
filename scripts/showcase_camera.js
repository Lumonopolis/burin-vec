() => {
  const el = s => document.querySelector(s);
  const rect = s => el(s).getBoundingClientRect();
  const center = s => {
    const r = rect(s);
    return [r.x + r.width / 2, r.y + r.height / 2];
  };
  const bench = el("#bench");
  const poses = {};
  function go(name) {
    bench.style.transform = "none";
    const canvas = rect("#main-canvas");
    const controls = (selector, z) => [...center(selector), z];
    const subject = (zoom, y, x = .47) => [canvas.x + canvas.width * x, canvas.y + canvas.height * y, zoom];
    let pose;
    switch (name) {
      case "bench": pose = controls("#bench", .8); break;
      case "proof": pose = subject(2, .39, .5); break;
      case "portrait": pose = subject(2.4, .43); break;
      case "views": pose = controls("#views", 3.44); break;
      case "plate": pose = [center("#ring")[0], center("#ring")[1]-56, 1.66]; break;
      case "carve": pose = [center("#carve")[0], rect("#modes").bottom + 106, 3.5]; break;
      case "relief": pose = subject(2.4, .43); break;
      case "engraving": pose = [center("#sliders")[0], rect("#sliders").bottom - 112, 3.1]; break;
      case "pull": pose = [rect("#exp-ribbon-svg").x - 6 + 640/3.07, center("#pull")[1] - 33, 3.07]; break;
    }
    if (poses[name] && String(poses[name]) !== String(pose)) throw Error("Framing changed for " + name);
    poses[name] = pose;
    const [x, y, z] = pose;
    const b = rect("#bench");
    bench.style.transformOrigin = "0 0";
    bench.style.transform = `translate(${640-z*x+(z-1)*b.x}px,${360-z*y+(z-1)*b.y}px) scale(${z})`;
  }
  function sweep(deg) {
    const [x, y] = center("#ring");
    const r = rect("#ring").width / 2;
    const a = deg * Math.PI / 180;
    return [x + r * Math.cos(a), y + r * Math.sin(a)];
  }
  function stroke({guide, t}) {
    const path = guide === 1
      ? [[.294,.385], [.378,.454], [.304,.577], [.518,.622]]
      : [[.631,.363], [.490,.420], [.700,.511], [.505,.573]];
    const r = rect("#main-canvas");
    const s = 1-t;
    const weights = [s**3, 3*t*s*s, 3*t*t*s, t**3];
    const [x, y] = [0,1].map(i => path.reduce((sum, p, j) => sum + p[i]*weights[j], 0));
    return [r.left + x*r.width, r.top + y*r.height];
  }
  function pitch(value) {
    const r = rect("#sl-pitch .wave-range");
    return [r.left + r.width * (value - 2.6) / 8.4, center("#sl-pitch .wave-index")[1]];
  }
  const times = new WeakMap();
  function animate(frame) {
    for (const anim of document.getAnimations()) {
      if (!times.has(anim)) {
        times.set(anim, frame);
        anim.pause();
      }
      const time = (frame - times.get(anim)) * 1000 / 30;
      if (time < anim.effect.getComputedTiming().endTime) anim.currentTime = time;
      else anim.finish();
    }
  }
  window.camera = {go, poses, center, stroke, pitch, sweep, animate};
}
