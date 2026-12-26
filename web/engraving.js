const tools = {
  banknote: {
    name: "Banknote", width: 5,
    edge: `<path d="M0 52 4 57 0 69-4 57Z" fill="#b4bfc0"/>
      <path d="M0 52V69L4 57Z" fill="#5d6c72" stroke="none"/>
      <path d="M-3 57H3" stroke="#eef3ee" stroke-width=".8"/>`,
  },
  copperplate: {
    name: "Copper", width: 7,
    edge: `<path d="M-3.5 54H3.5V63L-3.5 67Z" fill="#bbc3bf"/>
      <path d="M-3.5 60 3.5 56V63L-3.5 67Z" fill="#5b676b"/>
      <path d="M-3 61 3 58" stroke="#f1f2ec"/>`,
  },
  woodcut: {
    name: "Woodcut", width: 6,
    edge: `<path d="M-3 52Q-3 58-7 62C-5 70 5 70 7 62Q3 58 3 52" fill="url(#steel-woodcut)"/>
      <path d="M-7 62Q0 56 7 62Q0 70-7 62Z" fill="#46565b"/>
      <path d="M-6 62Q0 69 6 62" fill="none" stroke="#f4f6f1" stroke-width="1.1"/>`,
  },
  vcarve: {
    name: "V-carve", width: 6,
    edge: `<path d="M-3 50H3L8 55 0 69-8 55Z" fill="#d0a44c"/>
      <path d="M0 55 8 55 0 69Z" fill="#895820" stroke="none"/>
      <path d="M-8 55H0L0 69Z" fill="#f2d286" stroke="none"/>
      <path d="M-8 55H8M0 55V69" stroke="#795022" stroke-width=".8"/>`,
  },
};

function craft(button) {
  const key = button.dataset.preset;
  const { name, width, edge } = tools[key];
  button.classList.add("ct");
  button.innerHTML = `<svg viewBox="-23 0 46 71" aria-hidden="true">
    <defs>
      <radialGradient id="box-${key}" cx=".32" cy=".21" r=".78">
        <stop stop-color="#efd4a8"/><stop offset=".53" stop-color="#cda56d"/>
        <stop offset=".82" stop-color="#a8773f"/><stop offset="1" stop-color="#72502c"/>
      </radialGradient>
      <linearGradient id="steel-${key}">
        <stop stop-color="#7b8280"/><stop offset=".31" stop-color="#f5f7f6"/>
        <stop offset=".55" stop-color="#a2aeae"/><stop offset=".61" stop-color="#657577"/>
        <stop offset="1" stop-color="#a8b4b0"/>
      </linearGradient>
    </defs>
    <g stroke="#263b32" stroke-width=".95" stroke-linejoin="round">
      <path d="M${-width/2} 27h${width}V56h${-width}Z" fill="url(#steel-${key})"/>
      ${edge}
      <path d="M-7 26C-8 22-18 21-18 13C-18-2 18-2 18 13C18 21 8 22 7 26L6 30H-6Z" fill="url(#box-${key})"/>
      <g fill="none" stroke="#75471f" stroke-width=".55" opacity=".55">
        <path d="M-14 8Q-7 3 4 6T16 11M-17 15Q-8 12 1 16T16 17M-12 20Q-4 18 9 21"/>
        <path d="M-3 4C11 7-2 10-10 10M-12 16Q-7 15 1 18M-6 24Q2 22 7 24"/>
      </g>
      <path d="M-13 10Q-10 6-4 6" stroke="#ffefd1" stroke-linecap="round" fill="none" opacity=".84"/>
      <rect x="-6" y="27" width="12" height="5" rx="1.2" fill="url(#steel-${key})"/>
      <path d="M-5 30.4H5" stroke-width=".7"/>
    </g>
  </svg><span>${name}</span>`;
}

function cutter(button) {
  const degrees = Number(button.dataset.vbit);
  const slope = Math.tan(degrees * Math.PI / 360);
  const depth = Math.min(23, 13 / slope);
  const half = depth * slope;
  button.classList.add("ct");
  button.innerHTML = `<svg viewBox="-16 0 32 30" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M-14 3H14" stroke-dasharray="2 2"/>
    <path d="M${-half} 3L0 ${3+depth}L${half} 3" stroke-width="2.2" stroke-linejoin="round"/>
  </svg><span>${degrees}°</span>`;
}

const stocks = {
  brass: [220,179,98], walnut: [158,109,70], maple: [232,207,162], slate: [36,41,48], rag: [246,240,227],
};

function stock(button) {
  const kind = button.dataset.mat;
  const [r,g,b] = stocks[kind];
  const chip = document.createElement("canvas");
  chip.width = chip.height = 160;
  chip.setAttribute("aria-hidden", "true");
  const c = chip.getContext("2d");
  const image = c.createImageData(160,160);
  let seed = 127;
  const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - .5;
  const { sin, cos } = Math;
  for (let y = 0; y < 160; y++) {
    const streak = noise();
    for (let x = 0; x < 160; x++) {
      const i = (y * 160 + x) * 4;
      const u = x / 160, v = y / 160;
      let value, light;
      if (kind === "brass") {
        const brush = .955 + .045 * sin(y * 1.7 + sin(x * .03) * 2);
        const shine = Math.exp(-((u+v-.78)**2) * 10);
        value = brush * (.85 - .16*v + .24*shine);
        light = 22*shine + 14*streak + 7*noise();
      } else if (kind === "walnut" || kind === "maple") {
        const dark = kind === "walnut";
        const band = x*.178 + 2.4*sin(y*.021 + x*.05) + .8*sin(x*.073 - y*.014);
        const pore = Math.sin(4*band + .24*cos(y*.04) + .16*noise());
        value = dark ? .63 + .13*cos(band) : .99 + .05*cos(band);
        light = 6*(1-v) - (pore > .7 ? 15 : 0) + 9*noise();
      } else if (kind === "slate") {
        value = 1.12 - .18*u + .05*sin(y*.21 + 2*sin(x*.027));
        light = 19*noise() + 6*sin(.18*x + .03*y) + 5*streak;
      } else {
        value = .99 - .038*v;
        light = 14*noise() + 4*sin(x*.9+y*.7)*cos(y*1.1-x*.4);
      }
      image.data[i] = r*value + light;
      image.data[i+1] = g*value + light;
      image.data[i+2] = b*value + light;
      image.data[i+3] = 255;
    }
  }
  c.putImageData(image,0,0);
  const caption = document.createElement("span");
  caption.textContent = kind;
  button.replaceChildren(chip,caption);
}

function guilloche() {
  let d = "";
  for (let k = 0; k < 5; k++) {
    for (let i = 0; i <= 200; i++) {
      const t = i / 200;
      const y = 3 + 2.5*k + 2.5*Math.sin(10*Math.PI*t + k*1.34)*Math.cos(1.5*Math.PI*t + k*.3);
      d += (i ? "L" : "M") + 1.75*i + " " + y.toFixed(2);
    }
  }
  return d;
}

const waves = guilloche();
function engravingSlider(el) {
  const key = el.id.slice(3);
  const label = el.dataset.label;
  const min = Number(el.getAttribute("min")), max = Number(el.getAttribute("max"));
  const step = Number(el.getAttribute("step"));
  const steps = Math.floor((max-min)/step + 1e-8);
  const width = 10 * Math.tan(31 * Math.PI / 180);
  el.tabIndex = 0;
  el.setAttribute("role","slider");
  el.setAttribute("aria-label",label);
  el.setAttribute("aria-valuemin",min);
  el.setAttribute("aria-valuemax",max);
  el.innerHTML = `<div class="wave-caption"><span></span><output id="val-${key}" for="${el.id}"></output></div>
    <div class="wave-track" aria-hidden="true">
      <svg class="wave-lines" viewBox="0 0 350 16" preserveAspectRatio="none">
        <defs><path id="lace-${key}" d="${waves}"/></defs>
        <use href="#lace-${key}"/>
        <use href="#lace-${key}"/>
      </svg>
      <div class="wave-range">
        <svg class="wave-index" viewBox="-8 -11 16 22">
          <path d="M0 -10L${width} 0L0 10L${-width} 0Z"/>
        </svg>
      </div>
    </div>`;
  el.querySelector("span").textContent = label;
  const range = el.querySelector(".wave-range");
  const output = el.querySelector("output");
  let value;
  function set(v) {
    const num = v === "" || !Number.isFinite(Number(v)) ? (max + min)/2 : Number(v);
    const next = Math.min(max, Math.max(min, num));
    if (next === value) return;
    value = next;
    el.style.setProperty("--fraction",(value - min)/(max-min));
    el.setAttribute("aria-valuenow",value);
    output.textContent = key === "pitch" ? value.toFixed(1) + " px"
      : key === "cross" && !value ? "Off"
      : value.toFixed(2);
    if (key === "width") {
      const times = document.createElement("span");
      times.className = "times";
      times.textContent = "×";
      output.append(times);
    }
    el.setAttribute("aria-valuetext", output.textContent);
  }
  Object.defineProperty(el, "value", { get: () => String(value), set });
  set(el.getAttribute("value"));
  const fire = type => el.dispatchEvent(new Event(type, { bubbles: true }));
  function edit(v) {
    const old = value;
    const index = Math.min(steps, Math.max(0, Math.round((v - min)/step + 1e-8)));
    set(Number((min + index * step).toFixed(6)));
    if (old === value) return false;
    fire("input");
    return true;
  }

  let start = null;
  function move(e) {
    const rect = range.getBoundingClientRect();
    edit(min + (max-min)*(e.clientX-rect.left)/rect.width);
  }
  el.addEventListener("pointerdown", e => {
    if (e.button !== 0 || !e.isPrimary) return;
    el.setPointerCapture(e.pointerId);
    start = value;
    move(e);
  });
  el.addEventListener("pointermove", e => {
    if (el.hasPointerCapture(e.pointerId)) move(e);
  });
  el.addEventListener("pointerup", e => {
    if (el.hasPointerCapture(e.pointerId)) move(e);
  });
  el.addEventListener("lostpointercapture", () => {
    if (start !== null && start !== value) fire("change");
    start = null;
  });
  el.addEventListener("keydown", e => {
    let next;
    switch (e.key) {
      case "ArrowLeft": case "ArrowDown": next = value - step; break;
      case "ArrowRight": case "ArrowUp": next = value + step; break;
      case "PageDown": next = value - 10*step; break;
      case "PageUp": next = value + 10*step; break;
      case "Home": next = min; break;
      case "End": next = max; break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (edit(next)) fire("change");
  });
}

export function mountEngraving() {
  document.querySelectorAll("#tools [data-preset]").forEach(craft);
  document.querySelectorAll("#bits [data-vbit]").forEach(cutter);
  document.querySelectorAll("#stocks [data-mat]").forEach(stock);
  document.querySelectorAll("#sliders [id^='sl-']").forEach(engravingSlider);
}
