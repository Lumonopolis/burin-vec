import { cacheFinish, relight } from "./relight.js";
import { mountEngraving } from "./engraving.js";
import {
  engraveImage,
  estimateVcarveStats,
  exportPlotterSvg,
  exportRibbonSvg,
  exportVcarveGcode,
  getControllerExtension,
  getLoadedWasmByteLength,
  loadBurinWasm,
} from "./vendor/core/index.js";

const PLATES = {
  lincoln: {
    id: "lincoln",
    label: "Lincoln",
    src: "./demos/lincoln_1863.png",
    attribTitle: "Abraham Lincoln",
    attribDetail: "Alexander Gardner, 1863 · public domain",
    attribUrl: "https://commons.wikimedia.org/wiki/File:Abraham_Lincoln_O-77_matte_collodion_print.jpg",
  },
  vermeer: {
    id: "vermeer",
    label: "Vermeer",
    src: "./demos/pearl_earring_vermeer.png",
    attribTitle: "Girl with a Pearl Earring",
    attribDetail: "Vermeer, c. 1665 · public domain",
    attribUrl: "https://commons.wikimedia.org/wiki/File:1665_Girl_with_a_Pearl_Earring.jpg",
  },
  liberty: {
    id: "liberty",
    label: "Liberty",
    src: "./demos/statue_of_liberty.png",
    attribTitle: "Statue of Liberty",
    attribDetail: "Wikimedia Commons · public domain",
    attribUrl: "https://commons.wikimedia.org/wiki/File:Statue_of_Liberty_7.jpg",
  },
};

const PRESETS = {
  banknote: {
    pitchPx: 3.6,
    flowStrength: 0.90,
    crossStrength: 0.72,
    crossThresh: 0.50,
    crossAngleDeg: 62,
    autoDetail: 0.72,
    stippleStrength: 0.68,
    gamma: 1.00,
    widthScale: 1.00,
    vbitAngleDeg: 60,
    sigmaTensor: 3.2,
    edgeBoost: 0.16,
    paperColor: "#f7f3e8",
    inkColor: "#111319",
  },
  copperplate: {
    pitchPx: 5.0,
    flowStrength: 0.88,
    crossStrength: 0.72,
    crossThresh: 0.50,
    crossAngleDeg: 62,
    autoDetail: 0.60,
    stippleStrength: 0.50,
    gamma: 1.00,
    widthScale: 1.00,
    vbitAngleDeg: 60,
    sigmaTensor: 3.2,
    edgeBoost: 0.14,
    paperColor: "#fbf7ee",
    inkColor: "#16120f",
  },
  woodcut: {
    pitchPx: 7.2,
    flowStrength: 0.92,
    crossStrength: 0.00,
    crossThresh: 0.65,
    crossAngleDeg: 62,
    autoDetail: 0.25,
    stippleStrength: 0.00,
    gamma: 1.18,
    widthScale: 1.12,
    vbitAngleDeg: 90,
    sigmaTensor: 4.0,
    edgeBoost: 0.24,
    paperColor: "#f8f4e8",
    inkColor: "#0c0c0e",
  },
  vcarve: {
    pitchPx: 6.2,
    flowStrength: 0.86,
    crossStrength: 0.65,
    crossThresh: 0.55,
    crossAngleDeg: 62,
    autoDetail: 0.35,
    stippleStrength: 0.00,
    gamma: 1.05,
    widthScale: 1.00,
    vbitAngleDeg: 60,
    sigmaTensor: 3.4,
    edgeBoost: 0.15,
    paperColor: "#f7f3e8",
    inkColor: "#111319",
  },
};

const MM_PER_IN = 25.4;

const CONTROLLER_LABELS = {
  grbl: "GRBL (.nc)",
  linuxcnc: "LinuxCNC (.ngc)",
  mach3: "Mach3/4 (.tap)",
  shopbot: "ShopBot (.sbp)",
};

const DEFAULT_LIGHT = { x: -0.58, y: -0.62 };

const state = {
  wasmReady: false,
  plateId: "lincoln",
  customName: "",
  viewMode: "engraving", // "engraving" | "vcarve" | "split" | "paths"
  preset: "banknote",
  material: "brass", // "brass" | "walnut" | "maple" | "slate" | "rag"
  prevMaterialBeforeInvert: null,
  invertTone: false,
  brushMode: "none", // "none" | "flow" | "detail"
  flowGuides: [], // Array<{ points: Array<[number, number]>, radiusPx: number, strength: number }>
  detailBrushes: [], // Array<{ points: Array<[number, number]>, radiusPx: number, strength: number }>
  sculptHistory: [], // Array<"flow" | "detail">
  activeGuidePoints: null,
  showTearoutMap: false,
  tearoutFragilePct: 0,
  lightX: DEFAULT_LIGHT.x,
  lightY: DEFAULT_LIGHT.y,
  params: { ...PRESETS.banknote },
  cam: {
    controller: "grbl", // "grbl" | "linuxcnc" | "mach3" | "shopbot"
    units: "mm", // "mm" | "in"
    widthMm: 150.0,
    maxDepthMm: 2.0,
    stepdownMm: 0.0,
    safeZMm: 5.0,
    feedMmMin: 900.0,
    plungeMmMin: 300.0,
    spindleRpm: 12000,
  },
  splitRatio: 0.5,
  zoom: 1.0,
  panX: 0,
  panY: 0,
  width: 0,
  height: 0,
  gray: null,
  result: null,
  lastMs: 0,
  runToken: 0,
  loadToken: 0,
  loadingPlate: false,
  debounceTimer: 0,
  reliefDebounceTimer: 0,
  busyTimer: 0,
  pendingRaf: 0,
  needsEngrave: false,
  // Offscreen caches
  origCanvas: document.createElement("canvas"),
  engravingCanvas: document.createElement("canvas"),
  engravingKey: "",
  reliefCanvas: document.createElement("canvas"),
  surface: null,
  reliefZBuf: null,
  reliefZKey: "",
  reliefKey: "",
  tearoutBuf: null,
  tearoutKey: "",
  pathsCanvas: document.createElement("canvas"),
  pathsKey: "",
};

mountEngraving();
const el = {
  message: document.getElementById("message"),
  caption: document.getElementById("caption"),
  ring: document.getElementById("ring"),
  risk: document.getElementById("risk"),
  riskPercent: document.getElementById("risk-percent"),
  work: document.getElementById("work-toggle"),
  order: document.getElementById("order"),
  summary: document.getElementById("summary"),
  stage: document.getElementById("stage"),
  canvasWrap: document.getElementById("canvas-wrap"),
  canvas: document.getElementById("main-canvas"),
  splitDivider: document.getElementById("split-divider"),
  dropOverlay: document.getElementById("drop-overlay"),
  lightPuck: document.getElementById("light-puck"),
  fileInput: document.getElementById("file-input"),
  zoomOut: document.getElementById("zoom-out"),
  zoomFit: document.getElementById("zoom-fit"),
  zoomIn: document.getElementById("zoom-in"),
  slPitch: document.getElementById("sl-pitch"),
  slFlow: document.getElementById("sl-flow"),
  slCross: document.getElementById("sl-cross"),
  slGamma: document.getElementById("sl-gamma"),
  slWidth: document.getElementById("sl-width"),
  btnInvert: document.getElementById("btn-invert"),
  btnFlowBrush: document.getElementById("btn-flow-brush"),
  btnDetailBrush: document.getElementById("btn-detail-brush"),
  flowGuideBar: document.getElementById("flow-guide-bar"),
  guideCount: document.getElementById("guide-count"),
  guideUndo: document.getElementById("guide-undo"),
  guideClear: document.getElementById("guide-clear"),
  camController: document.getElementById("cam-controller"),
  camWidth: document.getElementById("cam-width"),
  camHeight: document.getElementById("cam-height"),
  camDepth: document.getElementById("cam-depth"),
  camStepdown: document.getElementById("cam-stepdown"),
  camSafeZ: document.getElementById("cam-safez"),
  camRpm: document.getElementById("cam-rpm"),
  camFeed: document.getElementById("cam-feed"),
  camPlunge: document.getElementById("cam-plunge"),
  camStats: document.getElementById("cam-stats"),
  btnTearoutMap: document.getElementById("btn-tearout-map"),
  camTearout: document.getElementById("cam-tearout"),
  expRibbonSvg: document.getElementById("exp-ribbon-svg"),
  expPlotterSvg: document.getElementById("exp-plotter-svg"),
  expGcode: document.getElementById("exp-gcode"),
  expPng: document.getElementById("exp-png"),
};

const ctx = el.canvas.getContext("2d", { alpha: false });

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

let revision = 0;
let error = "";
let lightAngle = -135;
Object.defineProperty(window, "__burinStats", {
  get() {
    const {wasmReady, viewMode, plateId, preset, material, tearoutFragilePct, showTearoutMap,
      zoom, lastMs, width, height, brushMode, splitRatio, customName} = state;
    return {wasmReady, wasmBytes: getLoadedWasmByteLength(), viewMode, plateId, preset, material,
      tearoutFragilePct, showTearoutMap, zoom, lastMs, width, height, lightAngle, revision,
      brushMode, splitRatio, customName, strokes: state.result?.strokes.length || 0,
      guideCount: state.sculptHistory.length, pitchPx: state.params.pitchPx,
      loading: state.loadingPlate || state.needsEngrave, error};
  }
});

function message(text = "") {
  window.clearTimeout(state.busyTimer);
  el.message.textContent = text;
  el.message.title = text;
  if (text) state.busyTimer = window.setTimeout(() => message(), 2500);
}

function reportError(text) {
  error = text;
  message(text);
}

function updateAttribution() {
  const plate = PLATES[state.plateId];
  if (plate && !state.customName) {
    const link = document.createElement("a");
    link.href = plate.attribUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = plate.attribTitle + " · " + plate.attribDetail;
    el.caption.replaceChildren(link);
  } else {
    el.caption.textContent = state.customName + " · " + state.width + " × " + state.height;
  }
}

const grouped = n => n.toLocaleString("en-US").replaceAll(",", " ");
function formatDuration(minutes) {
  const totalSec = Math.max(1, Math.round(minutes * 60));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs) return "≈ " + hrs + " h " + String(mins).padStart(2, "0");
  if (mins) return "≈ " + mins + " min " + secs + " s";
  return "≈ " + secs + " s";
}

function getCamExportOptions() {
  return {
    widthMm: state.cam.widthMm,
    vbitAngleDeg: state.params.vbitAngleDeg,
    maxDepthMm: state.cam.maxDepthMm,
    stepdownMm: state.cam.stepdownMm,
    safeZMm: state.cam.safeZMm,
    feedMmMin: state.cam.feedMmMin,
    plungeMmMin: state.cam.plungeMmMin,
    spindleRpm: state.cam.spindleRpm,
    units: state.cam.units,
    controller: state.cam.controller,
    widthScale: state.params.widthScale,
  };
}

function activeEngravingColors() {
  if (state.invertTone) {
    return { paperColor: "#13171e", inkColor: "#eef2f8" };
  }
  return { paperColor: state.params.paperColor, inkColor: state.params.inkColor };
}

function syncCamInputs(skipEl = null) {
  const isIn = state.cam.units === "in";
  const sc = isIn ? 1.0 / MM_PER_IN : 1.0;

  document.querySelectorAll("[data-units]").forEach((btn) => {
    const active = btn.dataset.units === state.cam.units;

    btn.setAttribute("aria-pressed", String(active));
  });
  if (el.camController && el.camController !== skipEl) {
    el.camController.value = state.cam.controller;
  }
  const ctrlLbl = CONTROLLER_LABELS[state.cam.controller] || CONTROLLER_LABELS.grbl;
  el.expGcode.title = `3D V-Carve CNC Toolpath (${ctrlLbl})`;

  const setNum = (inp, val, dec, minV, maxV, stepV = "any") => {
    inp.min = String(minV);
    inp.max = String(maxV);
    inp.step = String(stepV);
    if (inp !== skipEl) inp.value = Number(val.toFixed(dec)).toString();
  };

  setNum(el.camWidth, state.cam.widthMm * sc, isIn ? 2 : 1, isIn ? 0.2 : 5, isIn ? 196.85 : 5000);
  setNum(el.camDepth, state.cam.maxDepthMm * sc, isIn ? 3 : 2, isIn ? 0.002 : 0.05, isIn ? 1.968 : 50);
  setNum(el.camStepdown, state.cam.stepdownMm * sc, isIn ? 3 : 2, 0, isIn ? 1.968 : 50);
  setNum(el.camSafeZ, state.cam.safeZMm * sc, isIn ? 3 : 1, isIn ? 0.02 : 0.5, isIn ? 3.937 : 100);
  setNum(el.camFeed, state.cam.feedMmMin * sc, isIn ? 1 : 0, isIn ? 0.4 : 10, isIn ? 787.4 : 20000);
  setNum(el.camPlunge, state.cam.plungeMmMin * sc, isIn ? 1 : 0, isIn ? 0.2 : 5, isIn ? 393.7 : 10000);
  if (el.camRpm !== skipEl) el.camRpm.value = String(state.cam.spindleRpm);

  const aspect = state.width > 0 ? state.height / state.width : 1.2;
  setNum(el.camHeight, state.cam.widthMm * aspect * sc, isIn ? 2 : 1, 5 * aspect * sc, 5000 * aspect * sc);
}

function setWorkOrder(open) {
  el.work.setAttribute("aria-expanded", String(open));
  el.order.hidden = !open;
}

function updateCamStats() {
  const inch = state.cam.units === "in";
  const sc = inch ? 1 / MM_PER_IN : 1;
  const aspect = state.width ? state.height / state.width : 1.2;
  const length = mm => Number((mm * sc).toFixed(inch ? 2 : 1));
  const width = length(state.cam.widthMm);
  const height = length(state.cam.widthMm * aspect);
  if (document.activeElement !== el.camHeight) el.camHeight.value = height;
  if (document.activeElement !== el.camWidth) el.camWidth.value = width;
  if (!state.result) return;
  const st = estimateVcarveStats(state.result, getCamExportOptions());
  const duration = formatDuration(st.estMinutes);
  const z = (st.maxActualDepthMm * sc).toFixed(inch ? 3 : 2);
  const unit = state.cam.units;
  const passes = grouped(st.passCount) + (state.cam.stepdownMm > 0 ? " passes" : " cuts");
  const time = document.createElement("span");
  const approx = document.createElement("span");
  approx.className = "approx";
  approx.textContent = "≈";
  time.append(approx, duration.slice(1));
  el.camStats.replaceChildren("Z −" + z + " " + unit + " · " + passes, time);
  el.summary.replaceChildren(width + " × " + height + " " + unit + " · " + state.params.vbitAngleDeg + "° · ", time.cloneNode(true));
  const pitch = (st.pitchMm * sc).toFixed(inch ? 3 : 2);
  const risk = st.tearoutRisk === "high" || st.tearoutRisk === "caution";
  el.camTearout.textContent = (risk ? "tear-out risk" : "check ridges") +
    " · pitch " + pitch + " " + unit + (risk ? " · widen pitch or scale the plate" : "");
}

function syncFlowGuideUi() {
  const nF = state.flowGuides.length;
  const nD = state.detailBrushes.length;
  const nTot = nF + nD;
  el.btnInvert.classList.toggle("active", state.invertTone);
  el.btnInvert.setAttribute("aria-pressed", String(state.invertTone));
  el.btnFlowBrush.classList.toggle("active", state.brushMode === "flow");
  el.btnFlowBrush.setAttribute("aria-pressed", String(state.brushMode === "flow"));
  el.btnDetailBrush.classList.toggle("detail-active", state.brushMode === "detail");
  el.btnDetailBrush.setAttribute("aria-pressed", String(state.brushMode === "detail"));
  el.btnTearoutMap.classList.toggle("active", state.showTearoutMap);
  el.btnTearoutMap.setAttribute("aria-pressed", String(state.showTearoutMap));
  el.canvasWrap.classList.toggle("brush-active", state.brushMode !== "none");
  el.risk.hidden = !state.showTearoutMap || state.viewMode !== "vcarve";
  const counts = [];
  if (nF) counts.push(nF + (nF === 1 ? " flow guide" : " flow guides"));
  if (nD) counts.push(nD + (nD === 1 ? " detail zone" : " detail zones"));
  el.guideCount.textContent = counts.join(" · ") || (state.brushMode === "detail" ? "Draw a detail zone" :
    state.brushMode === "flow" ? "Draw a flow guide" : "0 flow guides");
  el.guideUndo.disabled = el.guideClear.disabled = nTot === 0;
}

function syncLightPuck() {
  const show = state.viewMode === "vcarve" || state.viewMode === "split";
  el.ring.hidden = el.lightPuck.hidden = !show;
  if (!show) return;
  const angle = lightAngle * Math.PI / 180;
  const x = Math.cos(angle), y = Math.sin(angle);
  const lamp = el.lightPuck;
  const radius = el.ring.clientWidth / 2;
  lamp.style.transform = "translate(-50%,-50%) translate(" + radius*x + "px," + radius*y + "px) rotate(" + (lightAngle + 180) + "deg)";
  lamp.setAttribute("aria-valuenow", Math.round(lightAngle));
  lamp.setAttribute("aria-valuetext", Math.round(lightAngle) + "°");
  el.ring.style.setProperty("--lx", x*26 + "%");
  el.ring.style.setProperty("--ly", y*26 + "%");
  el.canvasWrap.style.setProperty("--sx", -x*10 + "px");
  el.canvasWrap.style.setProperty("--sy", -y*10 + "px");
}

function syncControlsFromState() {
  const p = state.params;
  el.slPitch.value = p.pitchPx.toFixed(1);
  el.slFlow.value = p.flowStrength.toFixed(2);
  el.slCross.value = p.crossStrength.toFixed(2);
  el.slGamma.value = p.gamma.toFixed(2);
  el.slWidth.value = p.widthScale.toFixed(2);

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    const active = btn.dataset.preset === state.preset;

    btn.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-vbit]").forEach((btn) => {
    const active = Number(btn.dataset.vbit) === p.vbitAngleDeg;

    btn.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-mat]").forEach((btn) => {
    const active = btn.dataset.mat === state.material;

    btn.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-view]").forEach((btn) => {
    const active = btn.dataset.view === state.viewMode;

    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll("[data-plate]").forEach((btn) => {
    const active = !state.customName && btn.dataset.plate === state.plateId;

    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
  });
  if (state.customName) {
    const firstPlate = document.querySelector("[data-plate]");
    if (firstPlate) firstPlate.tabIndex = 0;
  }
  syncFlowGuideUi();
  const edges = {brass: "#896b35", maple: "#a78050", walnut: "#5e3924", slate: "#34373f", rag: "#d2caba"};
  el.canvasWrap.style.setProperty("--edge", edges[state.material]);
  if (el.stage.dataset.mode !== state.viewMode) {
    el.stage.dataset.mode = state.viewMode;
    setWorkOrder(state.viewMode === "vcarve");
    syncLightPuck();
    fitCanvasSize();
  }
  syncLightPuck();
  syncCamInputs();
}

function fitCanvasSize() {
  if (!state.width || !state.height) return;
  const relief = state.viewMode === "vcarve";
  const mobile = window.innerWidth <= 980;
  const size = el.stage.clientWidth;
  const diameter = el.ring.clientWidth;
  let k = Math.min((size - (mobile ? 48 : 120)) / state.width,
    (el.stage.clientHeight - (mobile ? 60 : 125)) / state.height);
  if (relief || state.viewMode === "split") {
    k = diameter * (relief ? .88 : .91) / Math.hypot(state.width, state.height);
  }
  el.canvasWrap.style.width = Math.max(1, Math.round(k * state.width)) + "px";
  el.canvasWrap.style.height = Math.max(1, Math.round(k * state.height)) + "px";
  applyTransform();
  syncLightPuck();
}

function applyTransform() {
  const rotation = state.viewMode === "vcarve" ? -2 : 0;
  el.canvasWrap.classList.toggle("pannable", state.zoom > 1);
  el.canvasWrap.style.transform = `translate(${state.panX}px, ${state.panY}px) rotate(${rotation}deg) scale(${state.zoom})`;
  const isFit = state.zoom === 1 && state.panX === 0 && state.panY === 0;
  const pct = Math.round(state.zoom * 100);
  el.zoomFit.textContent = isFit ? "Fit" : `${pct}%`;
  el.zoomFit.setAttribute("aria-label", isFit ? "Zoom fit (100%)" : `Zoom ${pct}%, reset to fit`);
}

function renderEngravingCanvas(targetCanvas, res, scale = 1.0) {
  const W = res.width;
  const H = res.height;
  targetCanvas.width = Math.round(W * scale);
  targetCanvas.height = Math.round(H * scale);
  const c = targetCanvas.getContext("2d", { alpha: false });
  const cols = activeEngravingColors();
  c.fillStyle = cols.paperColor;
  c.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

  c.save();
  if (scale !== 1.0) c.scale(scale, scale);
  c.fillStyle = cols.inkColor;

  const ws = state.params.widthScale;
  const sampleStep = scale > 1.0 ? 1.5 : 2.2;

  for (let si = 0; si < res.strokes.length; si++) {
    const st = res.strokes[si];
    const pts = [];
    const rads = [];
    if (st.cubics.length > 0) {
      for (let ci = 0; ci < st.cubics.length; ci++) {
        const cub = st.cubics[ci];
        const approx =
          Math.hypot(cub.p1[0] - cub.p0[0], cub.p1[1] - cub.p0[1]) +
          Math.hypot(cub.p2[0] - cub.p1[0], cub.p2[1] - cub.p1[1]) +
          Math.hypot(cub.p3[0] - cub.p2[0], cub.p3[1] - cub.p2[1]);
        const n = Math.max(4, Math.ceil(approx / sampleStep));
        for (let k = ci === 0 ? 0 : 1; k <= n; k++) {
          const t = k / n;
          const mt = 1.0 - t;
          const x =
            mt * mt * mt * cub.p0[0] +
            3 * mt * mt * t * cub.p1[0] +
            3 * mt * t * t * cub.p2[0] +
            t * t * t * cub.p3[0];
          const y =
            mt * mt * mt * cub.p0[1] +
            3 * mt * mt * t * cub.p1[1] +
            3 * mt * t * t * cub.p2[1] +
            t * t * t * cub.p3[1];
          const r = Math.max(0.05, (mt * cub.r0 + t * cub.r3) * ws);
          pts.push(x, y);
          rads.push(r);
        }
      }
    } else {
      const m = st.radii.length;
      for (let i = 0; i < m; i++) {
        pts.push(st.points[2 * i], st.points[2 * i + 1]);
        rads.push(Math.max(0.05, st.radii[i] * ws));
      }
    }
    const m = rads.length;
    if (m < 2) continue;

    const lx = new Float32Array(m);
    const ly = new Float32Array(m);
    const rx = new Float32Array(m);
    const ry = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const ia = i > 0 ? i - 1 : 0;
      const ib = i + 1 < m ? i + 1 : m - 1;
      const dx = pts[2 * ib] - pts[2 * ia];
      const dy = pts[2 * ib + 1] - pts[2 * ia + 1];
      const ln = Math.hypot(dx, dy);
      const nx = ln < 1e-6 ? 0.0 : -dy / ln;
      const ny = ln < 1e-6 ? 1.0 : dx / ln;
      const r = rads[i];
      const px = pts[2 * i];
      const py = pts[2 * i + 1];
      lx[i] = px + nx * r;
      ly[i] = py + ny * r;
      rx[i] = px - nx * r;
      ry[i] = py - ny * r;
    }

    c.beginPath();
    c.moveTo(lx[0], ly[0]);
    for (let i = 1; i < m; i++) c.lineTo(lx[i], ly[i]);
    for (let i = m - 1; i >= 0; i--) c.lineTo(rx[i], ry[i]);
    c.closePath();
    c.fill("nonzero");
  }
  c.restore();
}

function ensureEngravingCache() {
  if (!state.result) return;
  const cols = activeEngravingColors();
  const key = `${state.runToken}|${state.params.widthScale.toFixed(2)}|${cols.inkColor}|${cols.paperColor}`;
  if (state.engravingKey === key) return;
  renderEngravingCanvas(state.engravingCanvas, state.result, 1.0);
  state.engravingKey = key;
}

/**
 * Physically exact CPU CSG 3D V-Carve heightfield:
 *   z(u) = max(-maxDepthPx, -(r(s) - |u|) / tan(vbitAngle / 2))
 * Matches exportVcarveGcode depth geometry 1:1 with directional hillshading + AO.
 */
function ensureReliefCache(interactive = false) {
  if (!state.result) return;
  const res = state.result;
  const W = res.width;
  const H = res.height;
  const ws = state.params.widthScale;
  const angDeg = state.params.vbitAngleDeg;
  const wMm = Math.max(1.0, state.cam.widthMm);
  const maxDMm = Math.max(0.05, state.cam.maxDepthMm);
  const zKey = `${state.runToken}|${ws.toFixed(2)}|${angDeg}|${wMm.toFixed(2)}|${maxDMm.toFixed(3)}`;

  if (state.reliefZKey !== zKey || !state.reliefZBuf) {
    const zBuf = new Float32Array(W * H);
    const tanHalf = Math.tan(((angDeg * 0.5) * Math.PI) / 180.0);
    const invTanHalf = 1.0 / tanHalf;
    // Physical cap matching live CNC CAM width & max-depth clamp 1:1
    const maxDepthPx = (maxDMm / wMm) * W;

    for (let si = 0; si < res.strokes.length; si++) {
      const st = res.strokes[si];
      const segPts = [];
      const segRads = [];
      if (st.cubics.length > 0) {
        for (let ci = 0; ci < st.cubics.length; ci++) {
          const c = st.cubics[ci];
          const approx =
            Math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1]) +
            Math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1]) +
            Math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1]);
          const n = Math.max(2, Math.min(16, Math.ceil(approx / 4.5)));
          for (let k = ci === 0 ? 0 : 1; k <= n; k++) {
            const t = k / n;
            const mt = 1.0 - t;
            segPts.push(
              mt * mt * mt * c.p0[0] + 3 * mt * mt * t * c.p1[0] + 3 * mt * t * t * c.p2[0] + t * t * t * c.p3[0],
              mt * mt * mt * c.p0[1] + 3 * mt * mt * t * c.p1[1] + 3 * mt * t * t * c.p2[1] + t * t * t * c.p3[1],
            );
            segRads.push(Math.max(0.0, (mt * c.r0 + t * c.r3) * ws));
          }
        }
      } else {
        for (let i = 0; i < st.radii.length; i++) {
          segPts.push(st.points[2 * i], st.points[2 * i + 1]);
          segRads.push(Math.max(0.0, st.radii[i] * ws));
        }
      }
      const m = segRads.length;
      for (let i = 0; i < m - 1; i++) {
        const ax = segPts[2 * i];
        const ay = segPts[2 * i + 1];
        const bx = segPts[2 * (i + 1)];
        const by = segPts[2 * (i + 1) + 1];
        const ra = segRads[i];
        const rb = segRads[i + 1];
        const rMax = ra > rb ? ra : rb;
        if (rMax < 0.05) continue;

        const pad = Math.ceil(rMax + 0.5);
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx)) - pad);
        const x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx)) + pad);
        const y0 = Math.max(0, Math.floor(Math.min(ay, by)) - pad);
        const y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by)) + pad);

        const abx = bx - ax;
        const aby = by - ay;
        const abLen2 = abx * abx + aby * aby;
        const invAbLen2 = abLen2 > 1e-8 ? 1.0 / abLen2 : 0.0;

        for (let py = y0; py <= y1; py++) {
          const row = py * W;
          const dy0 = py - ay;
          for (let px = x0; px <= x1; px++) {
            const dx0 = px - ax;
            let t = (dx0 * abx + dy0 * aby) * invAbLen2;
            if (t < 0.0) t = 0.0;
            else if (t > 1.0) t = 1.0;
            const rEff = ra + (rb - ra) * t;
            const ex = dx0 - abx * t;
            const ey = dy0 - aby * t;
            const d2 = ex * ex + ey * ey;
            if (d2 >= rEff * rEff) continue;
            const dist = Math.sqrt(d2);
            let zCut = -(rEff - dist) * invTanHalf;
            if (zCut < -maxDepthPx) zCut = -maxDepthPx;
            const idx = row + px;
            if (zCut < zBuf[idx]) zBuf[idx] = zCut;
          }
        }
      }
    }
    state.reliefZBuf = zBuf;
    state.reliefZKey = zKey;
    state.reliefKey = "";
    state.tearoutKey = "";
  }

  // Exact 2-pass Euclidean-approx Chamfer Morphological Opening on uncut crests for physical wood tear-out heatmap
  if (state.showTearoutMap && state.tearoutKey !== zKey) {
    const N = W * H;
    const zBuf = state.reliefZBuf;
    const pxToMm = wMm / Math.max(1.0, W);
    const cutThreshPx = Math.max(0.05, 0.02 / pxToMm);
    // Exact pixel-boundary opening thresholds: a ridge of width W_px has max distUncut = (W_px + 1) / 2
    const rHigh = (0.35 / pxToMm + 1.0) * 0.5;
    const rCaut = (0.65 / pxToMm + 1.0) * 0.5;
    const INF = 1e6;

    const runChamfer = (seedBuf) => {
      for (let y = 0; y < H; y++) {
        const row = y * W;
        const rUp = (y - 1) * W;
        for (let x = 0; x < W; x++) {
          let v = seedBuf[row + x];
          if (v === 0) continue;
          if (x > 0) { const c = seedBuf[row + x - 1] + 1.0; if (c < v) v = c; }
          if (y > 0) {
            const c = seedBuf[rUp + x] + 1.0; if (c < v) v = c;
            if (x > 0) { const d = seedBuf[rUp + x - 1] + 1.4142; if (d < v) v = d; }
            if (x + 1 < W) { const d = seedBuf[rUp + x + 1] + 1.4142; if (d < v) v = d; }
          }
          seedBuf[row + x] = v;
        }
      }
      for (let y = H - 1; y >= 0; y--) {
        const row = y * W;
        const rDn = (y + 1) * W;
        for (let x = W - 1; x >= 0; x--) {
          let v = seedBuf[row + x];
          if (v === 0) continue;
          if (x + 1 < W) { const c = seedBuf[row + x + 1] + 1.0; if (c < v) v = c; }
          if (y + 1 < H) {
            const c = seedBuf[rDn + x] + 1.0; if (c < v) v = c;
            if (x + 1 < W) { const d = seedBuf[rDn + x + 1] + 1.4142; if (d < v) v = d; }
            if (x > 0) { const d = seedBuf[rDn + x - 1] + 1.4142; if (d < v) v = d; }
          }
          seedBuf[row + x] = v;
        }
      }
    };

    // Pass 1: distance from carved groove into uncut surface
    const distUncut = new Float32Array(N);
    for (let i = 0; i < N; i++) distUncut[i] = zBuf[i] < -cutThreshPx ? 0.0 : INF;
    runChamfer(distUncut);

    // Pass 2: distance from safe sturdy ridge cores (>= rHigh and >= rCaut)
    const dHigh = new Float32Array(N);
    const dCaut = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      dHigh[i] = distUncut[i] >= rHigh ? 0.0 : INF;
      dCaut[i] = distUncut[i] >= rCaut ? 0.0 : INF;
    }
    runChamfer(dHigh);
    runChamfer(dCaut);

    const risk = new Uint8Array(N);
    let uncutCnt = 0;
    let fragileCnt = 0;
    for (let i = 0; i < N; i++) {
      if (zBuf[i] < -cutThreshPx) continue;
      uncutCnt++;
      if (dHigh[i] > rHigh + 0.05) {
        risk[i] = 2; // < 0.35 mm high wood splinter collapse risk
        fragileCnt++;
      } else if (dCaut[i] > rCaut + 0.05) {
        risk[i] = 1; // 0.35 - 0.65 mm tight wood ridge caution
        fragileCnt++;
      }
    }
    state.tearoutBuf = risk;
    state.tearoutKey = zKey;
    state.tearoutFragilePct = uncutCnt > 0 ? (fragileCnt / uncutCnt) * 100.0 : 0.0;
  }
  el.riskPercent.textContent = state.tearoutFragilePct.toFixed(0) + "% fragile";

  const surfaceKey = zKey + "|" + state.material;
  const rKey = [surfaceKey, state.lightX, state.lightY, state.showTearoutMap, interactive].join("|");
  if (state.reliefKey === rKey) return;

  if (!state.surface || state.surface.img.width !== W || state.surface.img.height !== H) {
    state.reliefCanvas.width = W;
    state.reliefCanvas.height = H;
    state.surface = { img: new ImageData(W, H), buffer: new Float32Array(7 * W * H) };
  }
  const rCtx = state.reliefCanvas.getContext("2d", { alpha: false });
  const { img, buffer } = state.surface;
  const data = img.data;
  const zBuf = state.reliefZBuf;
  const riskBuf = state.showTearoutMap ? state.tearoutBuf : null;

  // Interactive draggable PBR key light + soft fill + Blinn-Phong / anisotropic half vector
  const lx = state.lightX;
  const ly = state.lightY;
  const r2Light = lx * lx + ly * ly;
  const lz = Math.sqrt(Math.max(0.14, 1.0 - Math.min(0.86, r2Light)));
  const lLen = Math.hypot(lx, ly, lz);
  const Lx = lx / lLen;
  const Ly = ly / lLen;
  const Lz = lz / lLen;
  const hx = Lx;
  const hy = Ly;
  const hz = Lz + 1.0;
  const hLen = Math.hypot(hx, hy, hz);
  const Hx = hx / hLen;
  const Hy = hy / hLen;
  const Hz = hz / hLen;

  const mat = state.material;
  if (interactive && state.surface.key === surfaceKey) {
    relight(data, buffer, mat, riskBuf, Lx, Ly, Lz, Hx, Hy, Hz);
    rCtx.putImageData(img, 0, 0);
    state.reliefKey = rKey;
    return;
  }
  const zGain = mat === "rag" ? 0.95 : 1.40;

  for (let y = 0; y < H; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < H ? y + 1 : H - 1;
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < W ? x + 1 : W - 1;
      const idx = row + x;
      const z = zBuf[idx];

      const gx = (zBuf[row + xp] - zBuf[row + xm]) * 0.5 * zGain;
      const gy = (zBuf[yp * W + x] - zBuf[ym * W + x]) * 0.5 * zGain;
      const invN = 1.0 / Math.sqrt(gx * gx + gy * gy + 1.0);
      const nx = -gx * invN;
      const ny = -gy * invN;
      const nz = invN;

      const diff = Math.max(0.0, nx * Lx + ny * Ly + nz * Lz);
      const ndoth = Math.max(0.0, nx * Hx + ny * Hy + nz * Hz);
      const depth = -z;
      const cutFactor = Math.min(1.0, depth * 0.56);
      const ao = Math.exp(-depth * 0.34);

      let r;
      let g;
      let b;

      if (mat === "brass") {
        // Anisotropic brushed antique brass (GGX-like cross-grain specular sheen + bronze patina)
        const brush = 0.955 + 0.045 * Math.sin(y * 1.7 + Math.sin(x * 0.03) * 2.0);
        const surfR = 220 * brush;
        const surfG = 179 * brush;
        const surfB = 98 * brush;
        const cutR = 46;
        const cutG = 33;
        const cutB = 19;
        const baseR = surfR * (1 - cutFactor * 0.75) + cutR * (cutFactor * 0.75);
        const baseG = surfG * (1 - cutFactor * 0.75) + cutG * (cutFactor * 0.75);
        const baseB = surfB * (1 - cutFactor * 0.75) + cutB * (cutFactor * 0.75);
        cacheFinish(buffer, idx, nx, ny, nz, baseR, baseG, baseB, ao, 0.62 + 0.35 * (1 - cutFactor));
        const anisoH = Math.max(0.0, 1.0 - Math.abs(ny * Hx - nx * Hy) * 0.55) * ndoth;
        const spec = Math.pow(anisoH, 22.0) * (0.62 + 0.35 * (1 - cutFactor));
        const shade = (0.32 + 0.80 * diff) * ao;
        r = baseR * shade + 255 * spec * 0.72;
        g = baseG * shade + 236 * spec * 0.62;
        b = baseB * shade + 176 * spec * 0.44;
      } else if (mat === "walnut") {
        // Figured oiled black walnut grain with satin sheen & rich carved end-grain contrast
        const grain = 0.89 + 0.11 * Math.sin(y * 0.085 + 2.6 * Math.sin(x * 0.011 + y * 0.004));
        const surfR = 158 * grain;
        const surfG = 109 * grain;
        const surfB = 70 * grain;
        const cutR = 28;
        const cutG = 16;
        const cutB = 9;
        const baseR = surfR * (1 - cutFactor * 0.74) + cutR * (cutFactor * 0.74);
        const baseG = surfG * (1 - cutFactor * 0.74) + cutG * (cutFactor * 0.74);
        const baseB = surfB * (1 - cutFactor * 0.74) + cutB * (cutFactor * 0.74);
        cacheFinish(buffer, idx, nx, ny, nz, baseR, baseG, baseB, ao, 0.24);
        const spec = Math.pow(ndoth, 16.0) * 0.24;
        const shade = (0.34 + 0.86 * diff) * ao;
        r = baseR * shade + 245 * spec;
        g = baseG * shade + 208 * spec;
        b = baseB * shade + 160 * spec;
      } else if (mat === "slate") {
        // Cleaved dark matte slate / anodized black aluminum with bright frosted engraved grooves
        const cleave = 0.92 + 0.08 * Math.sin(y * 0.14 + 1.9 * Math.sin(x * 0.018 + y * 0.008));
        const surfR = 30 * cleave;
        const surfG = 35 * cleave;
        const surfB = 43 * cleave;
        const cutR = 216;
        const cutG = 223;
        const cutB = 232;
        const baseR = surfR * (1 - cutFactor * 0.90) + cutR * (cutFactor * 0.90);
        const baseG = surfG * (1 - cutFactor * 0.90) + cutG * (cutFactor * 0.90);
        const baseB = surfB * (1 - cutFactor * 0.90) + cutB * (cutFactor * 0.90);
        cacheFinish(buffer, idx, nx, ny, nz, baseR, baseG, baseB, 0.76 + 0.24 * ao, 0.18 + 0.28 * cutFactor);
        const spec = Math.pow(ndoth, 20.0) * (0.18 + 0.28 * cutFactor);
        const shade = (0.44 + 0.70 * diff) * (0.76 + 0.24 * ao);
        r = baseR * shade + 240 * spec;
        g = baseG * shade + 246 * spec;
        b = baseB * shade + 255 * spec;
      } else if (mat === "rag") {
        // Mould-made cotton rag intaglio paper with micro-bevel embossed ink impression under raking light
        const fiber = 0.985 + 0.015 * Math.sin(x * 0.9 + y * 0.7) * Math.cos(y * 1.1 - x * 0.4);
        const inkMix = Math.min(1.0, depth * 1.15);
        const baseR = (246 * fiber) * (1 - inkMix) + 22 * inkMix;
        const baseG = (240 * fiber) * (1 - inkMix) + 21 * inkMix;
        const baseB = (227 * fiber) * (1 - inkMix) + 24 * inkMix;
        cacheFinish(buffer, idx, nx, ny, nz, baseR, baseG, baseB, 1, 0.16 * inkMix);
        const bevel = 0.62 + 0.44 * diff;
        const inkSheen = Math.pow(ndoth, 28.0) * 0.16 * inkMix;
        r = baseR * bevel + 255 * inkSheen;
        g = baseG * bevel + 250 * inkSheen;
        b = baseB * bevel + 240 * inkSheen;
      } else {
        // Hard maple stock with dark burned/carved V-grooves
        const grain = 0.94 + 0.06 * Math.sin(y * 0.07 + 1.8 * Math.sin(x * 0.009));
        const surfR = 232 * grain;
        const surfG = 207 * grain;
        const surfB = 162 * grain;
        const cutR = 62;
        const cutG = 42;
        const cutB = 26;
        const baseR = surfR * (1 - cutFactor * 0.72) + cutR * (cutFactor * 0.72);
        const baseG = surfG * (1 - cutFactor * 0.72) + cutG * (cutFactor * 0.72);
        const baseB = surfB * (1 - cutFactor * 0.72) + cutB * (cutFactor * 0.72);
        cacheFinish(buffer, idx, nx, ny, nz, baseR, baseG, baseB, ao, 0.16);
        const spec = Math.pow(ndoth, 14.0) * 0.16;
        const shade = (0.36 + 0.74 * diff) * ao;
        r = baseR * shade + 255 * spec;
        g = baseG * shade + 245 * spec;
        b = baseB * shade + 220 * spec;
      }

      if (riskBuf) {
        const rk = riskBuf[idx];
        if (rk === 2) {
          r = r * 0.22 + 245 * 0.78;
          g = g * 0.22 + 34 * 0.78;
          b = b * 0.22 + 56 * 0.78;
        } else if (rk === 1) {
          r = r * 0.42 + 248 * 0.58;
          g = g * 0.42 + 124 * 0.58;
          b = b * 0.42 + 28 * 0.58;
        }
      }

      const o = idx * 4;
      data[o] = clamp(Math.round(r), 0, 255);
      data[o + 1] = clamp(Math.round(g), 0, 255);
      data[o + 2] = clamp(Math.round(b), 0, 255);
      data[o + 3] = 255;
    }
  }

  state.surface.key = surfaceKey;
  rCtx.putImageData(img, 0, 0);
  state.reliefKey = rKey;
}

function ensurePathsCache(tracing = false) {
  if (!state.result) return;
  const key = `${state.runToken}/${tracing}`;
  if (state.pathsKey === key) return;
  const res = state.result;
  const W = res.width;
  const H = res.height;
  state.pathsCanvas.width = W;
  state.pathsCanvas.height = H;
  const pCtx = state.pathsCanvas.getContext("2d", { alpha: false });

  pCtx.fillStyle = tracing ? "#edf1e8" : "#10131a";
  pCtx.fillRect(0, 0, W, H);
  pCtx.save();
  pCtx.globalAlpha = 0.22;
  pCtx.drawImage(state.origCanvas, 0, 0);
  pCtx.restore();

  // 1. Subtle TSP rapid pen-up jumps
  pCtx.strokeStyle = tracing ? "rgba(94,127,110,.22)" : "rgba(255, 110, 110, 0.16)";
  pCtx.lineWidth = 0.7;
  pCtx.beginPath();
  for (let i = 0; i < res.strokes.length - 1; i++) {
    const a = res.strokes[i].points;
    const b = res.strokes[i + 1].points;
    pCtx.moveTo(a[a.length - 2], a[a.length - 1]);
    pCtx.lineTo(b[0], b[1]);
  }
  pCtx.stroke();

  // 2. Fitted cubic centerlines colored by layer
  const drawLayer = (layer, color) => {
    pCtx.strokeStyle = color;
    pCtx.lineWidth = 1.05;
    pCtx.lineCap = "round";
    pCtx.beginPath();
    for (let i = 0; i < res.strokes.length; i++) {
      const st = res.strokes[i];
      if (st.layer !== layer || st.cubics.length === 0) continue;
      const c0 = st.cubics[0];
      pCtx.moveTo(c0.p0[0], c0.p0[1]);
      for (let k = 0; k < st.cubics.length; k++) {
        const c = st.cubics[k];
        pCtx.bezierCurveTo(c.p1[0], c.p1[1], c.p2[0], c.p2[1], c.p3[0], c.p3[1]);
      }
    }
    pCtx.stroke();
  };
  drawLayer("primary", tracing ? "#1f4d3a" : "#f0b35a");
  drawLayer("crosshatch", tracing ? "#5e7f6e" : "#58a6ff");

  // 3. Structure-tensor ETF tangent field ticks overlaid crisply
  if (res.tx && res.ty && res.coh) {
    const stride = Math.max(22, Math.round(Math.min(W, H) / 30));
    const halfLen = stride * 0.28;
    pCtx.lineWidth = 1.15;
    for (let y = Math.floor(stride * 0.5); y < H; y += stride) {
      for (let x = Math.floor(stride * 0.5); x < W; x += stride) {
        const idx = y * W + x;
        const coh = res.coh[idx];
        const tx = res.tx[idx];
        const ty = res.ty[idx];
        pCtx.strokeStyle = `rgba(${tracing ? "15, 68, 48" : "68, 224, 200"}, ${(0.22 + 0.55 * coh).toFixed(2)})`;
        pCtx.beginPath();
        pCtx.moveTo(x - tx * halfLen, y - ty * halfLen);
        pCtx.lineTo(x + tx * halfLen, y + ty * halfLen);
        pCtx.stroke();
      }
    }
  }

  state.pathsKey = key;
}

function drawFlowGuideOverlay() {
  const showCommitted = state.brushMode !== "none" || state.viewMode === "paths";
  const fGuides = showCommitted ? state.flowGuides : [];
  const dBrushes = showCommitted ? state.detailBrushes : [];
  if (fGuides.length === 0 && dBrushes.length === 0 && !state.activeGuidePoints) return;

  const unit = state.width / Math.max(1, el.canvas.clientWidth);
  const stroke = (width = 2.5) => {
    ctx.strokeStyle = "#f4efe3";
    ctx.lineWidth = unit * (width + 2);
    ctx.stroke();
    ctx.strokeStyle = "#1f4d3a";
    ctx.lineWidth = unit * width;
    ctx.stroke();
  };

  const drawDetail = (pts, radiusPx, active) => {
    ctx.save();
    ctx.lineCap = "round";
    ctx.setLineDash([unit * .5, unit * 4]);
    const step = Math.max(1, Math.floor(pts.length / 8));
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += step) {
      const [x,y] = pts[i];
      ctx.moveTo(x + radiusPx, y);
      ctx.ellipse(x, y, radiusPx, .8 * radiusPx, 0, 0, 2*Math.PI);
    }
    stroke(active ? 1.9 : 1.5);
    ctx.restore();
  };

  const drawFlow = (pts, active) => {
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    stroke();

    const b = pts[pts.length - 1];
    const a = pts[Math.max(0, pts.length - 3)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const ln = Math.hypot(dx, dy);
    if (ln > 2.0) {
      const ux = dx / ln;
      const uy = dy / ln;
      const sz = unit * (active ? 9 : 7);
      ctx.beginPath();
      ctx.moveTo(b[0] - ux * sz - uy * sz * 0.55, b[1] - uy * sz + ux * sz * 0.55);
      ctx.lineTo(b[0], b[1]);
      ctx.lineTo(b[0] - ux * sz + uy * sz * 0.55, b[1] - uy * sz - ux * sz * 0.55);
      stroke();
    }
    ctx.restore();
  };

  for (let i = 0; i < dBrushes.length; i++) drawDetail(dBrushes[i].points, dBrushes[i].radiusPx, false);
  for (let i = 0; i < fGuides.length; i++) drawFlow(fGuides[i].points, false);
  if (state.activeGuidePoints) {
    if (state.brushMode === "detail") {
      const rad = Math.max(30, Math.round(Math.min(state.width, state.height) * 0.065));
      drawDetail(state.activeGuidePoints, rad, true);
    } else {
      drawFlow(state.activeGuidePoints, true);
    }
  }
}

function paintActiveView(interactive = false) {
  if (!state.result || !state.width || !state.height) return;
  const W = state.width;
  const H = state.height;
  if (el.canvas.width !== W || el.canvas.height !== H) {
    el.canvas.width = W;
    el.canvas.height = H;
  }

  const isSplit = state.viewMode === "split";
  el.splitDivider.classList.toggle("hidden", !isSplit);
  if (isSplit) {
    const pct = clamp(state.splitRatio * 100, 5, 95);
    el.canvasWrap.style.setProperty("--split", pct + "%");
    el.splitDivider.style.left = `${pct}%`;
    el.splitDivider.setAttribute("aria-valuenow", String(Math.round(pct)));
  }

  if (state.viewMode === "engraving") {
    ensureEngravingCache();
    ctx.drawImage(state.engravingCanvas, 0, 0);
  } else if (state.viewMode === "vcarve") {
    ensureReliefCache(interactive);
    ctx.drawImage(state.reliefCanvas, 0, 0);
  } else if (state.viewMode === "paths") {
    ensurePathsCache(true);
    ctx.drawImage(state.pathsCanvas, 0, 0);
  } else if (state.viewMode === "split") {
    ensureEngravingCache();
    const splitX = Math.round(W * clamp(state.splitRatio, 0.05, 0.95));
    ctx.drawImage(state.origCanvas, 0, 0, splitX, H, 0, 0, splitX, H);
    ctx.drawImage(state.engravingCanvas, splitX, 0, W - splitX, H, splitX, 0, W - splitX, H);
  }

  drawFlowGuideOverlay();
}

function executeEngraveSync() {
  if (!state.gray || !state.width || !state.height) return false;
  const p = state.params;
  try {
    const t0 = performance.now();
    const res = engraveImage(state.gray, state.width, state.height, {
      pitchPx: p.pitchPx,
      flowStrength: p.flowStrength,
      baseAngleDeg: -22.0,
      sigmaGrad: 1.4,
      sigmaTensor: p.sigmaTensor,
      edgeBoost: p.edgeBoost,
      crossHatch: p.crossStrength > 0.02,
      crossThresh: p.crossThresh,
      crossStrength: p.crossStrength,
      crossAngleDeg: p.crossAngleDeg ?? 62,
      autoDetail: p.autoDetail ?? 0.55,
      stippleStrength: p.stippleStrength ?? 0.0,
      gamma: p.gamma,
      invertTone: state.invertTone,
      flowGuides: state.flowGuides,
      detailBrushes: state.detailBrushes,
      returnFields: true,
      backend: state.wasmReady ? "wasm" : "ts",
    });
    state.lastMs = performance.now() - t0;
    state.result = res;
    state.needsEngrave = false;
    state.engravingKey = "";
    state.reliefZKey = "";
    state.reliefKey = "";
    state.tearoutKey = "";
    state.pathsKey = "";
    error = "";
    revision++;
    paintActiveView();
    updateCamStats();
    message("re-engraved · " + grouped(res.strokes.length) + " strokes · " + Math.round(state.lastMs) + " ms");
  } catch (err) {
    reportError(err instanceof Error ? err.message : "Engraving failed");
    return false;
  }
  return true;
}

function runEngraveNow() {
  if (!state.gray || !state.width || !state.height) return;
  window.clearTimeout(state.debounceTimer);
  state.debounceTimer = 0;
  window.cancelAnimationFrame(state.pendingRaf);
  state.pendingRaf = 0;
  state.needsEngrave = true;
  const token = ++state.runToken;
  message("engraving…");

  state.pendingRaf = requestAnimationFrame(() => {
    state.pendingRaf = 0;
    if (token !== state.runToken) return;
    executeEngraveSync();
  });
}

function ensureFreshResultForExport() {
  if (state.loadingPlate || !state.gray) return null;
  if (state.debounceTimer || state.pendingRaf || state.needsEngrave || !state.result) {
    window.clearTimeout(state.debounceTimer);
    state.debounceTimer = 0;
    window.cancelAnimationFrame(state.pendingRaf);
    state.pendingRaf = 0;
    state.runToken++;
    if (!executeEngraveSync()) return null;
  }
  return state.result;
}

function scheduleEngrave(delayMs = 55) {
  state.needsEngrave = true;
  window.clearTimeout(state.debounceTimer);
  state.debounceTimer = window.setTimeout(() => {
    state.debounceTimer = 0;
    runEngraveNow();
  }, delayMs);
}

function ingestImageElement(img, plateId, customName = "") {
  const maxDim = 1280;
  let W = img.naturalWidth || img.width;
  let H = img.naturalHeight || img.height;
  if (W < 8 || H < 8) {
    reportError("Image too small (min 8×8 px)");
    return;
  }
  const scale = Math.min(1.0, maxDim / Math.max(W, H));
  W = Math.max(8, Math.round(W * scale));
  H = Math.max(8, Math.round(H * scale));

  state.origCanvas.width = W;
  state.origCanvas.height = H;
  const oCtx = state.origCanvas.getContext("2d", { willReadFrequently: true });
  oCtx.fillStyle = "#ffffff";
  oCtx.fillRect(0, 0, W, H);
  oCtx.drawImage(img, 0, 0, W, H);

  const rgba = oCtx.getImageData(0, 0, W, H).data;
  const gray = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const o = i * 4;
    const lum = Math.round(0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
    gray[i] = lum;
    rgba[o] = lum;
    rgba[o + 1] = lum;
    rgba[o + 2] = lum;
    rgba[o + 3] = 255;
  }
  oCtx.putImageData(new ImageData(rgba, W, H), 0, 0);

  state.plateId = plateId;
  state.customName = customName;
  state.width = W;
  state.height = H;
  state.gray = gray;
  state.flowGuides = [];
  state.detailBrushes = [];
  state.sculptHistory = [];
  state.activeGuidePoints = null;
  state.zoom = 1.0;
  state.panX = 0;
  state.panY = 0;
  syncControlsFromState();
  updateAttribution();
  fitCanvasSize();
  runEngraveNow();
}

async function loadDemoPlate(plateId) {
  const plate = PLATES[plateId];
  if (!plate) return;
  window.clearTimeout(state.debounceTimer);
  state.debounceTimer = 0;
  window.cancelAnimationFrame(state.pendingRaf);
  state.pendingRaf = 0;
  const loadId = ++state.loadToken;
  state.loadingPlate = true;
  message(`Loading ${plate.label}…`);

  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error(`Failed to load ${plate.src}`));
      img.src = plate.src;
    });
    if (loadId !== state.loadToken) return;
    state.loadingPlate = false;
    ingestImageElement(img, plateId, "");
  } catch (err) {
    if (loadId !== state.loadToken) return;
    state.loadingPlate = false;
    reportError(err instanceof Error ? err.message : "Load error");
  }
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

async function handleUploadedFile(file) {
  if (!file) return;
  if (file.size > MAX_UPLOAD_BYTES) {
    reportError("File too large (max 25 MB)");
    return;
  }
  if (file.type && (!file.type.startsWith("image/") || file.type === "image/svg+xml")) {
    reportError("Unsupported file type (expected PNG/JPEG/WebP)");
    return;
  }
  window.clearTimeout(state.debounceTimer);
  state.debounceTimer = 0;
  window.cancelAnimationFrame(state.pendingRaf);
  state.pendingRaf = 0;
  const loadId = ++state.loadToken;
  state.loadingPlate = true;
  const url = URL.createObjectURL(file);
  message("Decoding image…");
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("Unsupported or corrupt image"));
      img.src = url;
    });
    if (loadId !== state.loadToken) return;
    state.loadingPlate = false;
    const cleanName = (file.name || "custom").replace(/\.[^.]+$/, "").slice(0, 32);
    ingestImageElement(img, state.plateId, cleanName);
  } catch (err) {
    if (loadId !== state.loadToken) return;
    state.loadingPlate = false;
    reportError(err instanceof Error ? err.message : "Decode error");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  message("pulled " + filename);
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function activeSlug() {
  const raw = state.customName || state.plateId || "plate";
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "plate";
}

function bindEvents() {
  for (const event of ["pointerdown", "keydown", "change", "wheel", "dragenter"]) {
    document.addEventListener(event, () => {
      error = "";
      if (el.message.textContent) message();
    }, {capture: true, passive: true});
  }
  document.getElementById("upload").addEventListener("click", () => el.fileInput.click());
  el.work.addEventListener("click", () => setWorkOrder(el.order.hidden));
  for (let i = 0; i < 24; ++i) {
    const tick = document.createElementNS("http://www.w3.org/2000/svg", "path");
    tick.setAttribute("d", i%3 ? "M357 0h6" : "M354 0h12");
    tick.setAttribute("stroke-width", i%3 ? 1 : 1.6);
    tick.setAttribute("transform", "rotate(" + i*15 + ")");
    document.getElementById("ticks").append(tick);
  }
  document.querySelectorAll("[data-plate]").forEach((btn) => {
    btn.addEventListener("click", () => loadDemoPlate(btn.dataset.plate));
  });

  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.viewMode = btn.dataset.view;
      if (state.viewMode !== "vcarve") {
        state.showTearoutMap = false;
        state.surface = null;
        state.reliefKey = "";
      }
      syncControlsFromState();
      paintActiveView();
    });
  });

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.dataset.preset;
      const preset = PRESETS[name];
      if (!preset) return;
      state.preset = name;
      state.params = { ...preset };
      syncControlsFromState();
      runEngraveNow();
    });
  });

  document.querySelectorAll("[data-vbit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.params.vbitAngleDeg = Number(btn.dataset.vbit);
      syncControlsFromState();
      updateCamStats();
      if (state.viewMode === "vcarve") paintActiveView();
    });
  });

  document.querySelectorAll("[data-mat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.material = btn.dataset.mat;
      syncControlsFromState();
      if (state.viewMode === "vcarve") paintActiveView();
    });
  });

  document.querySelectorAll("[data-units]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.units === "in" ? "in" : "mm";
      if (state.cam.units === next) return;
      state.cam.units = next;
      syncCamInputs();
      updateCamStats();
    });
  });

  el.camController.addEventListener("change", () => {
    state.cam.controller = el.camController.value || "grbl";
    syncCamInputs(el.camController);
  });

  el.btnInvert.addEventListener("click", () => {
    state.invertTone = !state.invertTone;
    if (state.invertTone && state.viewMode === "vcarve") {
      state.prevMaterialBeforeInvert = state.material;
      state.material = "slate";
    } else if (!state.invertTone && state.prevMaterialBeforeInvert && state.material === "slate") {
      state.material = state.prevMaterialBeforeInvert;
      state.prevMaterialBeforeInvert = null;
    }
    syncControlsFromState();
    runEngraveNow();
  });

  el.btnFlowBrush.addEventListener("click", () => {
    state.brushMode = state.brushMode === "flow" ? "none" : "flow";
    syncFlowGuideUi();
    paintActiveView();
  });

  el.btnDetailBrush.addEventListener("click", () => {
    state.brushMode = state.brushMode === "detail" ? "none" : "detail";
    syncFlowGuideUi();
    paintActiveView();
  });

  el.btnTearoutMap.addEventListener("click", () => {
    state.showTearoutMap = !state.showTearoutMap;
    if (state.showTearoutMap && state.viewMode !== "vcarve") {
      state.viewMode = "vcarve";
    }
    syncControlsFromState();
    paintActiveView();
    updateCamStats();
  });

  const undoSculptStroke = () => {
    const lastKind = state.sculptHistory.pop();
    if (!lastKind) return;
    if (lastKind === "detail") state.detailBrushes.pop();
    else state.flowGuides.pop();
    syncFlowGuideUi();
    runEngraveNow();
  };

  el.guideUndo.addEventListener("click", undoSculptStroke);

  el.guideClear.addEventListener("click", () => {
    if (state.sculptHistory.length === 0) return;
    state.flowGuides = [];
    state.detailBrushes = [];
    state.sculptHistory = [];
    state.activeGuidePoints = null;
    syncFlowGuideUi();
    runEngraveNow();
  });


  let lightPointerId = null;
  let lightFrame = 0;
  function setLight(degrees, reset = false) {
    lightAngle = ((degrees + 540) % 360) - 180;
    const t = lightAngle * Math.PI / 180;
    const radius = Math.hypot(DEFAULT_LIGHT.x, DEFAULT_LIGHT.y);
    state.lightX = reset ? DEFAULT_LIGHT.x : radius * Math.cos(t);
    state.lightY = reset ? DEFAULT_LIGHT.y : radius * Math.sin(t);
    syncLightPuck();
    if (state.viewMode === "vcarve" && !lightFrame) {
      lightFrame = requestAnimationFrame(() => {
        lightFrame = 0;
        if (state.viewMode === "vcarve") paintActiveView(true);
      });
    }
  }
  const setLightFromClient = (x, y) => {
    const r = el.ring.getBoundingClientRect();
    const angle = Math.atan2(y - r.top - r.height/2, x - r.left - r.width/2);
    setLight(angle * 180 / Math.PI);
  };
  el.lightPuck.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || lightPointerId !== null) return;
    e.stopPropagation();
    lightPointerId = e.pointerId;
    try { el.lightPuck.setPointerCapture(e.pointerId); } catch {}
    setLightFromClient(e.clientX, e.clientY);
  });
  el.lightPuck.addEventListener("pointermove", (e) => {
    if (lightPointerId !== e.pointerId) return;
    setLightFromClient(e.clientX, e.clientY);
  });
  const endLightDrag = (e) => {
    if (e && lightPointerId !== e.pointerId) return;
    lightPointerId = null;
  };
  el.lightPuck.addEventListener("pointerup", endLightDrag);
  el.lightPuck.addEventListener("pointercancel", endLightDrag);
  el.lightPuck.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    setLight(-135, true);
  });
  el.lightPuck.addEventListener("keydown", e => {
    const step = {ArrowRight:5, ArrowUp:5, ArrowDown:-5, ArrowLeft:-5};
    if (e.key === "Home") setLight(-135, true);
    else if (step[e.key]) setLight(Math.round(lightAngle) + step[e.key]);
    else return;
    e.preventDefault();
  });

  const bindTablistArrows = (selector) => {
    const tabs = Array.from(document.querySelectorAll(selector));
    tabs.forEach((btn, idx) => {
      btn.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
        e.preventDefault();
        let next = idx;
        if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
        else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = tabs.length - 1;
        tabs[next].focus();
        tabs[next].click();
      });
    });
  };
  bindTablistArrows("[data-plate]");
  bindTablistArrows("[data-view]");

  const bindCamField = (inp, key, minMm, maxMm, affectsRelief = false, isInt = false) => {
    const apply = (normalize) => {
      const txt = inp.value.trim();
      if (txt === "") {
        if (normalize) syncCamInputs();
        return;
      }
      const raw = Number(txt);
      if (!Number.isFinite(raw)) {
        if (normalize) syncCamInputs();
        return;
      }
      const mult = !isInt && state.cam.units === "in" ? MM_PER_IN : 1.0;
      const aspect = inp === el.camHeight && state.width ? state.height / state.width : 1;
      const scale = mult / aspect;
      let val = isInt ? Math.round(clamp(raw, minMm, maxMm)) : clamp(raw * scale, minMm, maxMm);
      if (key === "stepdownMm" && val > 0 && val < 0.05) val = 0.05;
      state.cam[key] = val;
      if (normalize) syncCamInputs();
      updateCamStats();
      if (affectsRelief && state.viewMode === "vcarve") {
        window.clearTimeout(state.reliefDebounceTimer);
        if (normalize) {
          state.reliefDebounceTimer = 0;
          paintActiveView();
        } else {
          state.reliefDebounceTimer = window.setTimeout(() => {
            state.reliefDebounceTimer = 0;
            if (state.viewMode === "vcarve") paintActiveView();
          }, 50);
        }
      }
    };
    let dirty = false;
    inp.addEventListener("input", () => {
      dirty = true;
      apply(false);
    });
    const commit = () => {
      if (!dirty) return;
      dirty = false;
      apply(true);
    };
    inp.addEventListener("change", commit);
    inp.addEventListener("blur", commit);
  };

  bindCamField(el.camWidth, "widthMm", 5.0, 5000.0, true, false);
  bindCamField(el.camHeight, "widthMm", 5.0, 5000.0, true);
  bindCamField(el.camDepth, "maxDepthMm", 0.05, 50.0, true, false);
  bindCamField(el.camStepdown, "stepdownMm", 0.0, 50.0, false, false);
  bindCamField(el.camSafeZ, "safeZMm", 0.5, 100.0, false, false);
  bindCamField(el.camFeed, "feedMmMin", 10.0, 20000.0, false, false);
  bindCamField(el.camPlunge, "plungeMmMin", 5.0, 10000.0, false, false);
  bindCamField(el.camRpm, "spindleRpm", 0, 60000, false, true);

  el.slPitch.addEventListener("input", () => {
    state.preset = "";
    state.params.pitchPx = Number(el.slPitch.value);
    syncControlsFromState();
    scheduleEngrave(65);
  });

  el.slFlow.addEventListener("input", () => {
    state.preset = "";
    state.params.flowStrength = Number(el.slFlow.value);
    syncControlsFromState();
    scheduleEngrave(65);
  });

  el.slCross.addEventListener("input", () => {
    state.preset = "";
    state.params.crossStrength = Number(el.slCross.value);
    syncControlsFromState();
    scheduleEngrave(65);
  });

  el.slGamma.addEventListener("input", () => {
    state.preset = "";
    state.params.gamma = Number(el.slGamma.value);
    syncControlsFromState();
    scheduleEngrave(65);
  });

  el.slWidth.addEventListener("input", () => {
    state.params.widthScale = Number(el.slWidth.value);
    syncControlsFromState();
    updateCamStats();
    paintActiveView();
  });

  el.fileInput.addEventListener("change", () => {
    const file = el.fileInput.files?.[0];
    el.fileInput.value = "";
    if (file) handleUploadedFile(file);
  });

  // Drag & drop upload
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      dragDepth++;
      el.dropOverlay.classList.remove("hidden");
    }
  });
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dropOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.dropOverlay.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (file) handleUploadedFile(file);
  });

  // Split-Swipe pointer + keyboard control
  let splitPointerId = null;
  const setSplitFromClientX = (clientX) => {
    const rect = el.canvasWrap.getBoundingClientRect();
    if (rect.width <= 1) return;
    state.splitRatio = clamp((clientX - rect.left) / rect.width, 0.05, 0.95);
    paintActiveView();
  };
  el.splitDivider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || splitPointerId !== null) return;
    e.stopPropagation();
    splitPointerId = e.pointerId;
    try { el.splitDivider.setPointerCapture(e.pointerId); } catch {}
    setSplitFromClientX(e.clientX);
  });
  el.splitDivider.addEventListener("pointermove", (e) => {
    if (splitPointerId !== e.pointerId) return;
    setSplitFromClientX(e.clientX);
  });
  const endSplitDrag = (e) => {
    if (e && splitPointerId !== e.pointerId) return;
    splitPointerId = null;
  };
  el.splitDivider.addEventListener("pointerup", endSplitDrag);
  el.splitDivider.addEventListener("pointercancel", endSplitDrag);
  el.splitDivider.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      state.splitRatio = clamp(state.splitRatio - 0.05, 0.05, 0.95);
      paintActiveView();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      state.splitRatio = clamp(state.splitRatio + 0.05, 0.05, 0.95);
      paintActiveView();
    }
  });

  // Canvas zoom, pan & flow-guide brush painting
  let stagePointerId = null;
  let panning = false;
  let paintingGuide = false;
  let stageSplitDrag = false;
  let panStartX = 0;
  let panStartY = 0;
  let origPanX = 0;
  let origPanY = 0;

  const clientToImagePoint = (clientX, clientY) => {
    const rect = el.canvas.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return null;
    const angle = state.viewMode === "vcarve" ? -2 * Math.PI / 180 : 0;
    const dx = clientX - rect.left - rect.width/2;
    const dy = clientY - rect.top - rect.height/2;
    const c = Math.cos(angle), s = Math.sin(angle);
    const scale = rect.width / (c * el.canvas.clientWidth + Math.abs(s) * el.canvas.clientHeight);
    const x = (.5 + (dx*c + dy*s) / (el.canvas.clientWidth * scale)) * state.width;
    const y = (.5 + (dy*c - dx*s) / (el.canvas.clientHeight * scale)) * state.height;
    return [clamp(x,0,state.width-1), clamp(y,0,state.height-1)];
  };

  el.stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || stagePointerId !== null) return;
    if (e.target.closest("#split-divider, #light-puck, button, input, select")) return;
    if (state.brushMode !== "none" && e.target === el.canvas && state.width > 0 && state.height > 0) {
      const pt = clientToImagePoint(e.clientX, e.clientY);
      if (pt) {
        stagePointerId = e.pointerId;
        paintingGuide = true;
        state.activeGuidePoints = [pt];
        try { el.stage.setPointerCapture(e.pointerId); } catch {}
        paintActiveView();
        return;
      }
    }
    if (state.viewMode === "split" && state.zoom <= 1.0 && e.target === el.canvas) {
      stagePointerId = e.pointerId;
      stageSplitDrag = true;
      try { el.stage.setPointerCapture(e.pointerId); } catch {}
      setSplitFromClientX(e.clientX);
      return;
    }
    if (state.zoom <= 1.0) return;
    stagePointerId = e.pointerId;
    panning = true;
    panStartX = e.clientX;
    panStartY = e.clientY;
    origPanX = state.panX;
    origPanY = state.panY;
    try { el.stage.setPointerCapture(e.pointerId); } catch {}
  });
  el.stage.addEventListener("pointermove", (e) => {
    if (stagePointerId !== e.pointerId) return;
    if (paintingGuide && state.activeGuidePoints) {
      const pt = clientToImagePoint(e.clientX, e.clientY);
      if (pt) {
        const last = state.activeGuidePoints[state.activeGuidePoints.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 4.0) {
          state.activeGuidePoints.push(pt);
          paintActiveView();
        }
      }
      return;
    }
    if (stageSplitDrag) {
      setSplitFromClientX(e.clientX);
      return;
    }
    if (!panning) return;
    state.panX = origPanX + (e.clientX - panStartX);
    state.panY = origPanY + (e.clientY - panStartY);
    applyTransform();
  });
  const endStagePointer = (e) => {
    if (e && stagePointerId !== e.pointerId) return;
    const isCancel = e && e.type === "pointercancel";
    stagePointerId = null;
    if (paintingGuide) {
      paintingGuide = false;
      const pts = state.activeGuidePoints;
      state.activeGuidePoints = null;
      if (!isCancel && state.brushMode === "detail" && pts && pts.length >= 1) {
        const radiusPx = Math.max(30, Math.round(Math.min(state.width, state.height) * 0.065));
        state.detailBrushes.push({ points: pts, radiusPx, strength: 1.0 });
        state.sculptHistory.push("detail");
        syncFlowGuideUi();
        runEngraveNow();
      } else if (!isCancel && state.brushMode === "flow" && pts && pts.length >= 2) {
        const radiusPx = Math.max(36, Math.round(Math.min(state.width, state.height) * 0.085));
        state.flowGuides.push({ points: pts, radiusPx, strength: 0.92 });
        state.sculptHistory.push("flow");
        syncFlowGuideUi();
        runEngraveNow();
      } else {
        paintActiveView();
      }
    }
    panning = false;
    stageSplitDrag = false;
  };
  el.stage.addEventListener("pointerup", endStagePointer);
  el.stage.addEventListener("pointercancel", endStagePointer);
  el.stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      state.zoom = clamp(state.zoom * factor, 0.5, 6.0);
      if (state.zoom <= 1.0) {
        state.panX = 0;
        state.panY = 0;
      }
      applyTransform();
    },
    { passive: false },
  );

  el.zoomIn.addEventListener("click", () => {
    state.zoom = clamp(state.zoom * 1.25, 0.5, 6.0);
    applyTransform();
  });
  el.zoomOut.addEventListener("click", () => {
    state.zoom = clamp(state.zoom / 1.25, 0.5, 6.0);
    if (state.zoom <= 1.0) {
      state.panX = 0;
      state.panY = 0;
    }
    applyTransform();
  });
  el.zoomFit.addEventListener("click", () => {
    state.zoom = 1.0;
    state.panX = 0;
    state.panY = 0;
    applyTransform();
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      paintingGuide = false;
      panning = false;
      stageSplitDrag = false;
      stagePointerId = null;
      splitPointerId = null;
      lightPointerId = null;
      state.activeGuidePoints = null;
      if (state.brushMode !== "none") {
        state.brushMode = "none";
        syncFlowGuideUi();
      }
      paintActiveView();
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) return;
      if (state.sculptHistory.length > 0) {
        e.preventDefault();
        undoSculptStroke();
      }
    }
  });
  window.addEventListener("resize", () => {
    fitCanvasSize();
  });

  document.querySelectorAll("#pull button").forEach(button => {
    let release;
    button.addEventListener("click", () => {
      clearTimeout(release);
      button.classList.add("inked");
      release = window.setTimeout(() => button.classList.remove("inked"), 120);
    });
  });

  el.expRibbonSvg.addEventListener("click", () => {
    const res = ensureFreshResultForExport();
    if (!res) return;
    const cols = activeEngravingColors();
    const svg = exportRibbonSvg(res, {
      inkColor: cols.inkColor,
      paperColor: cols.paperColor,
      includePaperBg: true,
      includeInkscapePowerstroke: true,
      widthScale: state.params.widthScale,
    });
    const invTag = state.invertTone ? "-inverted" : "";
    downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), `burin-vec-${activeSlug()}${invTag}-ribbon.svg`);
  });

  el.expPlotterSvg.addEventListener("click", () => {
    const res = ensureFreshResultForExport();
    if (!res) return;
    const svg = exportPlotterSvg(res, {
      primaryColor: state.invertTone ? "#eef2f8" : "#111319",
      crossColor: "#1d4ed8",
      penWidthPx: 1.0,
    });
    const invTag = state.invertTone ? "-inverted" : "";
    downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), `burin-vec-${activeSlug()}${invTag}-plotter.svg`);
  });

  el.expGcode.addEventListener("click", () => {
    const res = ensureFreshResultForExport();
    if (!res) return;
    const gc = exportVcarveGcode(res, getCamExportOptions());
    const uTag = state.cam.units === "in" ? "in" : "mm";
    const ctrl = state.cam.controller || "grbl";
    const ext = getControllerExtension(ctrl);
    downloadBlob(
      new Blob([gc], { type: "text/plain;charset=utf-8" }),
      `burin-vec-${activeSlug()}-vcarve-${ctrl}-${state.params.vbitAngleDeg}deg-${uTag}${ext}`,
    );
  });

  el.expPng.addEventListener("click", () => {
    const res = ensureFreshResultForExport();
    if (!res) return;
    let outCanvas;
    let suffix = state.viewMode;
    let tempCanvas = null;
    if (state.viewMode === "vcarve") {
      ensureReliefCache();
      outCanvas = state.reliefCanvas;
    } else if (state.viewMode === "paths") {
      ensurePathsCache();
      outCanvas = state.pathsCanvas;
    } else if (state.viewMode === "split") {
      paintActiveView();
      outCanvas = el.canvas;
    } else {
      suffix = "engraving-2x";
      tempCanvas = document.createElement("canvas");
      outCanvas = tempCanvas;
      renderEngravingCanvas(outCanvas, res, 2.0);
    }
    const filename = `burin-vec-${activeSlug()}-${suffix}.png`;
    outCanvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, filename);
      if (tempCanvas) {
        tempCanvas.width = 0;
        tempCanvas.height = 0;
      }
    }, "image/png");
  });
}

async function init() {
  bindEvents();
  syncControlsFromState();
  try {
    await loadBurinWasm();
    state.wasmReady = true;
  } catch (err) {
    console.warn("WASM unavailable. Using TypeScript.", err);
    state.wasmReady = false;
  }
  await loadDemoPlate("lincoln");
}

init();
