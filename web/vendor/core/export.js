function escAttr(val) {
    return String(val)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}
function cleanPos(val, def) {
    return val !== undefined && Number.isFinite(val) && val > 0 ? val : def;
}
function cleanNonNeg(val, def) {
    return val !== undefined && Number.isFinite(val) && val >= 0 ? val : def;
}
function fmt(v) {
    if (!Number.isFinite(v))
        return "0";
    const scaled = Math.floor(Math.abs(v) * 100.0 + 0.5);
    if (scaled === 0)
        return "0";
    const sign = v < 0.0 ? "-" : "";
    const whole = Math.floor(scaled / 100);
    const frac = scaled % 100;
    if (frac === 0)
        return `${sign}${whole}`;
    if (frac % 10 === 0)
        return `${sign}${whole}.${frac / 10}`;
    return `${sign}${whole}.${String(frac).padStart(2, "0")}`;
}
function q10Int(v) {
    if (!Number.isFinite(v))
        return 0;
    const s = Math.floor(Math.abs(v) * 10.0 + 0.5);
    return v < 0.0 ? -s : s;
}
function fmt1Int(iv) {
    if (iv === 0)
        return "0";
    const sign = iv < 0 ? "-" : "";
    const a = Math.abs(iv);
    const whole = Math.floor(a / 10);
    const frac = a % 10;
    return frac === 0 ? `${sign}${whole}` : `${sign}${whole}.${frac}`;
}
function fmt1(v) {
    return fmt1Int(q10Int(v));
}
function fmtFixed(v, decimals) {
    const x = Number.isFinite(v) ? v : 0.0;
    const scale = 10 ** decimals;
    const scaled = Math.floor(Math.abs(x) * scale + 0.5);
    if (scaled === 0)
        return decimals === 0 ? "0" : `0.${"0".repeat(decimals)}`;
    const sign = x < 0.0 ? "-" : "";
    if (decimals === 0)
        return `${sign}${scaled}`;
    const whole = Math.floor(scaled / scale);
    const frac = scaled % scale;
    return `${sign}${whole}.${String(frac).padStart(decimals, "0")}`;
}
function round2(v) {
    if (!Number.isFinite(v))
        return 0;
    const scaled = Math.floor(Math.abs(v) * 100.0 + 0.5);
    if (scaled === 0)
        return 0;
    return (v < 0 ? -scaled : scaled) / 100.0;
}
function pointSegDist2_2d(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 <= 1e-12) {
        const ex = px - ax;
        const ey = py - ay;
        return ex * ex + ey * ey;
    }
    let t = ((px - ax) * dx + (py - ay) * dy) / l2;
    if (t < 0.0)
        t = 0.0;
    else if (t > 1.0)
        t = 1.0;
    const ex = px - (ax + t * dx);
    const ey = py - (ay + t * dy);
    return ex * ex + ey * ey;
}
function q100(v) {
    if (!Number.isFinite(v))
        return 0.0;
    const s = Math.floor(Math.abs(v) * 100.0 + 0.5);
    return (v < 0.0 ? -s : s) / 100.0;
}
function rdp2d(pts, tol) {
    const n = pts.length;
    if (n <= 2 || tol <= 0.0)
        return pts;
    const qpts = pts.map(([x, y]) => [q100(x), q100(y)]);
    const tol2 = tol * tol;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length > 0) {
        const [lo, hi] = stack.pop();
        if (hi - lo <= 1)
            continue;
        const [ax, ay] = qpts[lo];
        const [bx, by] = qpts[hi];
        let bestI = -1;
        let bestD2 = tol2;
        for (let i = lo + 1; i < hi; i++) {
            const [px, py] = qpts[i];
            const d2 = pointSegDist2_2d(px, py, ax, ay, bx, by);
            if (d2 > bestD2 + 1e-6) {
                bestD2 = d2;
                bestI = i;
            }
        }
        if (bestI > 0) {
            keep[bestI] = 1;
            stack.push([lo, bestI], [bestI, hi]);
        }
    }
    const out = [];
    for (let i = 0; i < n; i++)
        if (keep[i])
            out.push(pts[i]);
    return out;
}
function rdp3d(pts, tolMm, zWeight = 2.0) {
    const n = pts.length;
    if (n <= 2 || tolMm <= 0.0)
        return pts;
    const qpts = pts.map(([x, y, z]) => [q100(x), q100(y), q100(z)]);
    const tol2 = tolMm * tolMm;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length > 0) {
        const [lo, hi] = stack.pop();
        if (hi - lo <= 1)
            continue;
        const [ax, ay, az] = qpts[lo];
        const [bx, by, bz] = qpts[hi];
        const azw = az * zWeight;
        const bzw = bz * zWeight;
        const dx = bx - ax;
        const dy = by - ay;
        const dz = bzw - azw;
        const l2 = dx * dx + dy * dy + dz * dz;
        let bestI = -1;
        let bestD2 = tol2;
        for (let i = lo + 1; i < hi; i++) {
            const [px, py, pz] = qpts[i];
            const pzw = pz * zWeight;
            let d2;
            if (l2 <= 1e-12) {
                const ex = px - ax;
                const ey = py - ay;
                const ez = pzw - azw;
                d2 = ex * ex + ey * ey + ez * ez;
            }
            else {
                let t = ((px - ax) * dx + (py - ay) * dy + (pzw - azw) * dz) / l2;
                if (t < 0.0)
                    t = 0.0;
                else if (t > 1.0)
                    t = 1.0;
                const ex = px - (ax + t * dx);
                const ey = py - (ay + t * dy);
                const ez = pzw - (azw + t * dz);
                d2 = ex * ex + ey * ey + ez * ez;
            }
            if (d2 > bestD2 + 1e-6) {
                bestD2 = d2;
                bestI = i;
            }
        }
        if (bestI > 0) {
            keep[bestI] = 1;
            stack.push([lo, bestI], [bestI, hi]);
        }
    }
    const out = [];
    for (let i = 0; i < n; i++)
        if (keep[i])
            out.push(pts[i]);
    return out;
}
function joinSvgNums(vals) {
    const parts = [];
    let prevHasDot = false;
    for (let k = 0; k < vals.length; k++) {
        const iv = vals[k];
        let s;
        let hasDot;
        if (iv === 0) {
            s = "0";
            hasDot = false;
        }
        else {
            const a = Math.abs(iv);
            const whole = Math.floor(a / 10);
            const frac = a % 10;
            const sign = iv < 0 ? "-" : "";
            if (frac === 0) {
                s = `${sign}${whole}`;
                hasDot = false;
            }
            else if (whole === 0) {
                s = `${sign}.${frac}`;
                hasDot = true;
            }
            else {
                s = `${sign}${whole}.${frac}`;
                hasDot = true;
            }
        }
        if (k > 0 && iv >= 0 && !(prevHasDot && s.startsWith("."))) {
            parts.push(` ${s}`);
        }
        else {
            parts.push(s);
        }
        prevHasDot = hasDot;
    }
    return parts.join("");
}
function strokeCenterlineD(st) {
    if (st.cubics.length === 0) {
        const m = st.radii.length;
        if (m < 2)
            return "";
        let cx = q10Int(st.points[0]);
        let cy = q10Int(st.points[1]);
        const x0s = fmt1Int(cx);
        const y0s = fmt1Int(cy);
        const nums = [];
        for (let i = 1; i < m; i++) {
            const nx = q10Int(st.points[2 * i]);
            const ny = q10Int(st.points[2 * i + 1]);
            nums.push(nx - cx, ny - cy);
            cx = nx;
            cy = ny;
        }
        return `M${x0s} ${y0s}l${joinSvgNums(nums)}`;
    }
    const c0 = st.cubics[0];
    let cx = q10Int(c0.p0[0]);
    let cy = q10Int(c0.p0[1]);
    const x0s = fmt1Int(cx);
    const y0s = fmt1Int(cy);
    const nums = [];
    for (let i = 0; i < st.cubics.length; i++) {
        const c = st.cubics[i];
        const x1 = q10Int(c.p1[0]);
        const y1 = q10Int(c.p1[1]);
        const x2 = q10Int(c.p2[0]);
        const y2 = q10Int(c.p2[1]);
        const x3 = q10Int(c.p3[0]);
        const y3 = q10Int(c.p3[1]);
        nums.push(x1 - cx, y1 - cy, x2 - cx, y2 - cy, x3 - cx, y3 - cy);
        cx = x3;
        cy = y3;
    }
    return `M${x0s} ${y0s}c${joinSvgNums(nums)}`;
}
function safeRad(v) {
    return Number.isFinite(v) ? v : 0.0;
}
function cleanRpm(val, def = 0) {
    if (val === undefined)
        return 12000;
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0)
        return def;
    return Math.min(60000, Math.trunc(val));
}
function compactOffsetPoints(st, ws, tol = 0.16) {
    const n = st.cubics.length;
    const vals = new Array(n + 1);
    for (let i = 0; i < n; i++)
        vals[i] = Math.max(0.05, safeRad(st.cubics[i].r0) * ws);
    vals[n] = Math.max(0.05, safeRad(st.cubics[n - 1].r3) * ws);
    const qvals = vals.map((v) => q10Int(v) / 10.0);
    const keep = new Uint8Array(n + 1);
    keep[0] = 1;
    keep[n] = 1;
    const stack = [[0, n]];
    while (stack.length > 0) {
        const [lo, hi] = stack.pop();
        if (hi - lo <= 1)
            continue;
        const v0 = qvals[lo];
        const v1 = qvals[hi];
        const span = hi - lo;
        let bestI = -1;
        let bestRatio = 1.0;
        for (let i = lo + 1; i < hi; i++) {
            const interp = v0 + (v1 - v0) * ((i - lo) / span);
            const err = Math.abs(qvals[i] - interp);
            const effTol = Math.min(tol, Math.max(0.05, interp * 0.25));
            const ratio = err / Math.max(1e-6, effTol);
            if (ratio > bestRatio + 1e-6) {
                bestRatio = ratio;
                bestI = i;
            }
        }
        if (bestI > 0) {
            keep[bestI] = 1;
            stack.push([lo, bestI], [bestI, hi]);
        }
    }
    const out = [];
    for (let i = 0; i <= n; i++)
        if (keep[i])
            out.push(`${i},${fmt1(vals[i])}`);
    return out.join("|");
}
function sampleStrokeRibbon(st, widthScale = 1.0, simplifyTolPx = 0.28) {
    const ws = cleanPos(widthScale, 1.0);
    const tol = cleanNonNeg(simplifyTolPx, 0.28);
    const pts = [];
    const rads = [];
    if (st.cubics.length > 0) {
        for (let si = 0; si < st.cubics.length; si++) {
            const c = st.cubics[si];
            const r0 = safeRad(c.r0);
            const r3 = safeRad(c.r3);
            const approx = Math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1]) +
                Math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1]) +
                Math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1]);
            const d1 = pointSegDist2_2d(c.p1[0], c.p1[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1]);
            const d2 = pointSegDist2_2d(c.p2[0], c.p2[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1]);
            const dev = Math.sqrt(d1 >= d2 ? d1 : d2);
            const dr = Math.abs(r3 - r0) * ws;
            const n = dev < 0.08 && dr < 0.12 ? 1 : Math.max(2, Math.min(16, Math.ceil(Math.max(approx / 4.5, dev * 2.5))));
            for (let k = si === 0 ? 0 : 1; k <= n; k++) {
                const t = k / n;
                const mt = 1.0 - t;
                const x = mt * mt * mt * c.p0[0] +
                    3 * mt * mt * t * c.p1[0] +
                    3 * mt * t * t * c.p2[0] +
                    t * t * t * c.p3[0];
                const y = mt * mt * mt * c.p0[1] +
                    3 * mt * mt * t * c.p1[1] +
                    3 * mt * t * t * c.p2[1] +
                    t * t * t * c.p3[1];
                const r = Math.max(0.05, (mt * r0 + t * r3) * ws);
                pts.push([x, y]);
                rads.push(r);
            }
        }
    }
    else {
        const m = st.radii.length;
        for (let i = 0; i < m; i++) {
            pts.push([st.points[2 * i], st.points[2 * i + 1]]);
            rads.push(Math.max(0.05, safeRad(st.radii[i]) * ws));
        }
    }
    const m = pts.length;
    if (m < 2)
        return "";
    let left = new Array(m);
    let right = new Array(m);
    for (let i = 0; i < m; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(m - 1, i + 1)];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const ln = Math.hypot(dx, dy);
        const nx = ln < 1e-6 ? 0.0 : -dy / ln;
        const ny = ln < 1e-6 ? 1.0 : dx / ln;
        const r = rads[i];
        const [x, y] = pts[i];
        left[i] = [x + nx * r, y + ny * r];
        right[i] = [x - nx * r, y - ny * r];
    }
    if (tol > 0.0) {
        left = rdp2d(left, tol);
        right = rdp2d(right, tol);
    }
    const poly = left.concat(right.slice().reverse());
    if (poly.length < 3)
        return "";
    let cx = q10Int(poly[0][0]);
    let cy = q10Int(poly[0][1]);
    const x0s = fmt1Int(cx);
    const y0s = fmt1Int(cy);
    const nums = [];
    for (let i = 1; i < poly.length; i++) {
        const nx = q10Int(poly[i][0]);
        const ny = q10Int(poly[i][1]);
        if (nx === cx && ny === cy)
            continue;
        nums.push(nx - cx, ny - cy);
        cx = nx;
        cy = ny;
    }
    if (nums.length < 4)
        return "";
    return `M${x0s} ${y0s}l${joinSvgNums(nums)}Z`;
}
export function exportRibbonSvg(res, options = {}) {
    const ws = cleanPos(options.widthScale, 1.0);
    const tol = cleanNonNeg(options.simplifyTolPx, 0.28);
    const safeInk = escAttr(options.inkColor ?? "#111319");
    const safePaper = escAttr(options.paperColor ?? "#fbf8f1");
    const includePaperBg = options.includePaperBg ?? true;
    const includePs = options.includeInkscapePowerstroke ?? true;
    const defsLines = [];
    const layers = { primary: [], crosshatch: [] };
    for (let idx = 0; idx < res.strokes.length; idx++) {
        const st = res.strokes[idx];
        const dRib = sampleStrokeRibbon(st, ws, tol);
        if (!dRib)
            continue;
        const bucket = layers[st.layer] ?? (layers[st.layer] = []);
        const isTinyDot = st.cubics.length === 1 &&
            Math.hypot(st.cubics[0].p3[0] - st.cubics[0].p0[0], st.cubics[0].p3[1] - st.cubics[0].p0[1]) < 14.0;
        if (includePs && st.cubics.length > 0 && !isTinyDot) {
            const origD = strokeCenterlineD(st);
            const opStr = compactOffsetPoints(st, ws, 0.16);
            const peId = `p${idx}`;
            defsLines.push(`<inkscape:path-effect id="${peId}" effect="powerstroke" is_visible="true" ` +
                `lpeversion="1.3" offset_points="${opStr}" start_linecap_type="zerowidth" ` +
                `end_linecap_type="zerowidth" linejoin_type="round" interpolator_type="CubicBezierJohan"/>`);
            bucket.push(`<path d="${dRib}" inkscape:path-effect="#${peId}" inkscape:original-d="${origD}"/>`);
        }
        else {
            bucket.push(`<path d="${dRib}"/>`);
        }
    }
    const ns = includePs
        ? 'xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"'
        : 'xmlns="http://www.w3.org/2000/svg"';
    const out = [`<svg ${ns} viewBox="0 0 ${res.width} ${res.height}" width="${res.width}" height="${res.height}">`];
    if (defsLines.length > 0) {
        out.push("  <defs>");
        out.push(...defsLines);
        out.push("  </defs>");
    }
    if (includePaperBg) {
        out.push(`  <rect width="100%" height="100%" fill="${safePaper}" />`);
    }
    const orderedLayers = ["primary", "crosshatch", ...Object.keys(layers).filter((k) => k !== "primary" && k !== "crosshatch")];
    for (const lname of orderedLayers) {
        if (layers[lname]?.length) {
            out.push(`  <g id="${escAttr(lname)}" fill="${safeInk}" fill-rule="nonzero" stroke="none">`);
            out.push(...layers[lname]);
            out.push("  </g>");
        }
    }
    out.push("</svg>");
    return `${out.join("\n")}\n`;
}
export function exportPlotterSvg(res, options = {}) {
    const pw = cleanPos(options.penWidthPx, 1.0);
    const colMap = {
        primary: escAttr(options.primaryColor ?? "#111319"),
        crosshatch: escAttr(options.crossColor ?? "#1d4ed8"),
    };
    const out = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${res.width} ${res.height}" width="${res.width}" height="${res.height}">`,
    ];
    const extraLayers = [];
    for (const s of res.strokes) {
        if (s.layer !== "primary" && s.layer !== "crosshatch" && !extraLayers.includes(s.layer)) {
            extraLayers.push(s.layer);
        }
    }
    for (const lname of ["primary", "crosshatch", ...extraLayers]) {
        const sub = res.strokes.filter((s) => s.layer === lname);
        if (sub.length === 0)
            continue;
        const strokeCol = colMap[lname] ?? colMap.primary;
        out.push(`  <g id="${escAttr(lname)}" fill="none" stroke="${strokeCol}" stroke-width="${fmt(pw)}" ` +
            'stroke-linecap="round" stroke-linejoin="round">');
        for (const st of sub) {
            const d = strokeCenterlineD(st);
            if (d)
                out.push(`    <path d="${d}" />`);
        }
        out.push("  </g>");
    }
    out.push("</svg>");
    return `${out.join("\n")}\n`;
}
function strokePointsFinite(st) {
    if (st.cubics.length > 0) {
        for (const c of st.cubics) {
            if (!(Number.isFinite(c.p0[0]) &&
                Number.isFinite(c.p0[1]) &&
                Number.isFinite(c.p1[0]) &&
                Number.isFinite(c.p1[1]) &&
                Number.isFinite(c.p2[0]) &&
                Number.isFinite(c.p2[1]) &&
                Number.isFinite(c.p3[0]) &&
                Number.isFinite(c.p3[1]))) {
                return false;
            }
        }
        return true;
    }
    if (st.radii.length < 2)
        return false;
    for (let i = 0; i < st.radii.length; i++) {
        if (!(Number.isFinite(st.points[2 * i]) && Number.isFinite(st.points[2 * i + 1])))
            return false;
    }
    return true;
}
function buildVcarvePasses(res, wMm, angDeg, maxD, stepdown, widthScale, tolMm, mergeGapMm) {
    const pxToMm = wMm / Math.max(1.0, res.width);
    const hMm = res.height * pxToMm;
    const tanHalf = Math.tan(((angDeg * 0.5) * Math.PI) / 180.0);
    const ws = cleanPos(widthScale, 1.0);
    const effStep = stepdown > 0.0 ? Math.max(0.05, stepdown) : 0.0;
    const simplified = [];
    for (const st of res.strokes) {
        if (!strokePointsFinite(st))
            continue;
        const rawPts = [];
        if (st.cubics.length > 0) {
            for (let si = 0; si < st.cubics.length; si++) {
                const c = st.cubics[si];
                const r0 = safeRad(c.r0);
                const r3 = safeRad(c.r3);
                const approx = Math.hypot(c.p1[0] - c.p0[0], c.p1[1] - c.p0[1]) +
                    Math.hypot(c.p2[0] - c.p1[0], c.p2[1] - c.p1[1]) +
                    Math.hypot(c.p3[0] - c.p2[0], c.p3[1] - c.p2[1]);
                const d1 = pointSegDist2_2d(c.p1[0], c.p1[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1]);
                const d2 = pointSegDist2_2d(c.p2[0], c.p2[1], c.p0[0], c.p0[1], c.p3[0], c.p3[1]);
                const dev = Math.sqrt(d1 >= d2 ? d1 : d2);
                const n = dev < 0.08 ? 1 : Math.max(2, Math.min(16, Math.ceil(Math.max(approx / 4.5, dev * 2.5))));
                const ts = [];
                for (let k = si === 0 ? 0 : 1; k <= n; k++)
                    ts.push(k / n);
                if (n === 1) {
                    const d0Raw = (Math.max(0.0, r0 * ws) * pxToMm) / tanHalf;
                    const d3Raw = (Math.max(0.0, r3 * ws) * pxToMm) / tanHalf;
                    if ((d0Raw > maxD) !== (d3Raw > maxD) && Math.abs(d3Raw - d0Raw) > 1e-9) {
                        const tC = (maxD - d0Raw) / (d3Raw - d0Raw);
                        if (tC > 1e-4 && tC < 1.0 - 1e-4)
                            ts.splice(ts.length - 1, 0, tC);
                    }
                }
                for (let ti = 0; ti < ts.length; ti++) {
                    const t = ts[ti];
                    const mt = 1.0 - t;
                    const xPx = mt * mt * mt * c.p0[0] +
                        3 * mt * mt * t * c.p1[0] +
                        3 * mt * t * t * c.p2[0] +
                        t * t * t * c.p3[0];
                    const yPx = mt * mt * mt * c.p0[1] +
                        3 * mt * mt * t * c.p1[1] +
                        3 * mt * t * t * c.p2[1] +
                        t * t * t * c.p3[1];
                    const rPx = Math.max(0.0, (mt * r0 + t * r3) * ws);
                    const x = xPx * pxToMm;
                    const y = hMm - yPx * pxToMm;
                    const d = Math.min(maxD, (rPx * pxToMm) / tanHalf);
                    rawPts.push([x, y, -d]);
                }
            }
        }
        else {
            const m = st.radii.length;
            if (m < 2)
                continue;
            for (let i = 0; i < m; i++) {
                const x = st.points[2 * i] * pxToMm;
                const y = hMm - st.points[2 * i + 1] * pxToMm;
                const d = Math.min(maxD, (Math.max(0.0, safeRad(st.radii[i])) * ws * pxToMm) / tanHalf);
                rawPts.push([x, y, -d]);
            }
        }
        if (rawPts.length < 2)
            continue;
        const simp = tolMm > 0.0 ? rdp3d(rawPts, tolMm, 2.0) : rawPts;
        if (simp.length >= 2)
            simplified.push(simp);
    }
    let passes = [];
    for (const seg of simplified) {
        let segMaxD = 0.0;
        for (const pt of seg)
            if (-pt[2] > segMaxD)
                segMaxD = -pt[2];
        if (effStep > 0.0 && segMaxD > effStep + 1e-6) {
            const nPass = Math.min(64, Math.max(1, Math.ceil((segMaxD - 1e-6) / effStep)));
            for (let pIdx = 1; pIdx <= nPass; pIdx++) {
                const cap = pIdx < nPass ? Math.min(maxD, pIdx * effStep) : maxD;
                passes.push(seg.map(([x, y, z]) => [x, y, z >= -cap ? z : -cap]));
            }
        }
        else {
            passes.push(seg);
        }
    }
    if (mergeGapMm > 0.0 && passes.length >= 2) {
        const mg2 = mergeGapMm * mergeGapMm;
        const merged = [passes[0].slice()];
        for (let i = 1; i < passes.length; i++) {
            const seg = passes[i];
            const prev = merged[merged.length - 1];
            const last = prev[prev.length - 1];
            const dx = seg[0][0] - last[0];
            const dy = seg[0][1] - last[1];
            const dz = Math.abs(seg[0][2] - last[2]);
            const d2 = dx * dx + dy * dy;
            const surfaceSafe = last[2] >= -0.05 && seg[0][2] >= -0.05;
            if (dz <= 0.02 && (d2 <= 1e-4 || (surfaceSafe && d2 <= mg2))) {
                const startK = d2 <= 1e-8 ? 1 : 0;
                for (let k = startK; k < seg.length; k++)
                    prev.push(seg[k]);
            }
            else {
                merged.push(seg.slice());
            }
        }
        passes = merged;
    }
    let maxActualDepth = 0.0;
    for (const seg of passes) {
        for (const pt of seg)
            if (-pt[2] > maxActualDepth)
                maxActualDepth = -pt[2];
    }
    return { widthMm: wMm, heightMm: hMm, passes, maxActualDepthMm: maxActualDepth };
}
export function estimateVcarveStats(res, options = {}) {
    const wMm = cleanPos(options.widthMm, 150.0);
    const angDeg = Math.max(15.0, Math.min(150.0, cleanPos(options.vbitAngleDeg, 60.0)));
    const maxD = cleanPos(options.maxDepthMm, 2.0);
    const stepdown = cleanNonNeg(options.stepdownMm, 0.0);
    const safeZ = cleanPos(options.safeZMm, 5.0);
    const feed = Math.max(1.0, cleanPos(options.feedMmMin, 900.0));
    const plunge = Math.max(1.0, cleanPos(options.plungeMmMin, 300.0));
    const ws = cleanPos(options.widthScale, 1.0);
    const tol = cleanNonNeg(options.simplifyTolMm, 0.03);
    const mgap = cleanNonNeg(options.mergeGapMm, 0.15);
    const rapid = cleanPos(options.rapidMmMin, 3000.0);
    const { widthMm, heightMm, passes, maxActualDepthMm } = buildVcarvePasses(res, wMm, angDeg, maxD, stepdown, ws, tol, mgap);
    let cutDist = 0.0;
    let plungeDist = 0.0;
    let rapidDist = 0.0;
    let simpPts = 0;
    let cx = 0.0;
    let cy = 0.0;
    for (const seg of passes) {
        simpPts += seg.length;
        const [x0, y0, z0] = seg[0];
        rapidDist += Math.hypot(x0 - cx, y0 - cy);
        plungeDist += Math.abs(safeZ - z0);
        let px = x0;
        let py = y0;
        let pz = z0;
        for (let i = 1; i < seg.length; i++) {
            const [x, y, z] = seg[i];
            cutDist += Math.sqrt((x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2);
            px = x;
            py = y;
            pz = z;
        }
        rapidDist += Math.abs(safeZ - pz);
        cx = px;
        cy = py;
    }
    if (passes.length > 0)
        rapidDist += Math.hypot(cx, cy);
    const estMin = cutDist / feed + plungeDist / plunge + rapidDist / rapid;
    const pitchMm = (res.pitchPx / Math.max(1.0, res.width)) * widthMm;
    const tanHalf = Math.tan(((angDeg * 0.5) * Math.PI) / 180.0);
    const maxGrooveW = 2.0 * maxActualDepthMm * tanHalf;
    const minRidge = Math.max(0.0, pitchMm - maxGrooveW);
    let tearoutRisk = "none";
    if (passes.length === 0)
        tearoutRisk = "none";
    else if (minRidge < 0.35)
        tearoutRisk = "high";
    else if (minRidge < 0.65)
        tearoutRisk = "caution";
    return {
        widthMm: round2(widthMm),
        heightMm: round2(heightMm),
        maxActualDepthMm: Math.round(maxActualDepthMm * 1000) / 1000,
        pitchMm: Math.round(pitchMm * 1000) / 1000,
        maxGrooveWidthMm: Math.round(maxGrooveW * 1000) / 1000,
        minRidgeMm: Math.round(minRidge * 1000) / 1000,
        tearoutRisk,
        passCount: passes.length,
        strokeCount: res.strokes.length,
        simplifiedPoints: simpPts,
        cutDistMm: Math.round(cutDist * 10) / 10,
        plungeDistMm: Math.round(plungeDist * 10) / 10,
        rapidDistMm: Math.round(rapidDist * 10) / 10,
        estMinutes: round2(estMin),
    };
}
const CONTROLLER_EXTS = {
    grbl: ".nc",
    linuxcnc: ".ngc",
    mach3: ".tap",
    shopbot: ".sbp",
};
function normalizeController(ctrl) {
    const c = String(ctrl ?? "grbl").trim().toLowerCase();
    if (c === "linuxcnc" || c === "mach3" || c === "shopbot" || c === "grbl")
        return c;
    throw new RangeError(`Unsupported CNC controller ${JSON.stringify(ctrl)}; expected grbl, linuxcnc, mach3, or shopbot`);
}
export function getControllerExtension(controller) {
    return CONTROLLER_EXTS[normalizeController(controller)];
}
export function exportVcarveGcode(res, options = {}) {
    const uNorm = String(options.units ?? "mm").trim().toLowerCase();
    if (uNorm !== "mm" && uNorm !== "in") {
        throw new RangeError(`Unsupported G-Code units ${JSON.stringify(options.units)}; expected 'mm' or 'in'`);
    }
    const ctrl = normalizeController(options.controller);
    const wMm = cleanPos(options.widthMm, 150.0);
    const angDeg = Math.max(15.0, Math.min(150.0, cleanPos(options.vbitAngleDeg, 60.0)));
    const maxD = cleanPos(options.maxDepthMm, 2.0);
    const rawStep = cleanNonNeg(options.stepdownMm, 0.0);
    const stepdown = rawStep > 0.0 ? Math.max(0.05, rawStep) : 0.0;
    const safeZ = cleanPos(options.safeZMm, 5.0);
    const feed = Math.max(1.0, cleanPos(options.feedMmMin, 900.0));
    const plunge = Math.max(1.0, cleanPos(options.plungeMmMin, 300.0));
    const rapid = Math.max(10.0, cleanPos(options.rapidMmMin, 3000.0));
    const rpm = cleanRpm(options.spindleRpm, 0);
    const ws = cleanPos(options.widthScale, 1.0);
    const tol = cleanNonNeg(options.simplifyTolMm, 0.03);
    const mgap = cleanNonNeg(options.mergeGapMm, 0.15);
    const useIn = uNorm === "in";
    const scale = useIn ? 1.0 / 25.4 : 1.0;
    const dec = useIn ? 4 : 2;
    const uLbl = useIn ? "in" : "mm";
    const fDec = useIn ? 2 : 0;
    const { widthMm, heightMm, passes, maxActualDepthMm } = buildVcarvePasses(res, wMm, angDeg, maxD, stepdown, ws, tol, mgap);
    const stepLbl = stepdown > 0.0 ? ` | Stepdown: ${fmtFixed(stepdown * scale, dec)} ${uLbl}` : "";
    const plateMeta = `Plate: ${fmtFixed(widthMm * scale, 2)} x ${fmtFixed(heightMm * scale, 2)} ${uLbl} | ` +
        `V-bit: ${fmtFixed(angDeg, 1)} deg | Max depth: ${fmtFixed(maxD * scale, dec)} ${uLbl} ` +
        `[actual ${fmtFixed(maxActualDepthMm * scale, dec)} ${uLbl}]${stepLbl}`;
    const spinOn = rpm > 0 && passes.length > 0;
    const safeS = fmtFixed(safeZ * scale, dec);
    if (ctrl === "shopbot") {
        if (passes.length === 0) {
            return `${[
                "' burin-vec 3D V-Carve Toolpath (ShopBot OpenSBP)",
                `' ${plateMeta}`,
                "' No cuts generated",
                "END",
            ].join("\n")}\n`;
        }
        const sDec = useIn ? 3 : 2;
        const xySec = Math.max(useIn ? 0.001 : 0.01, (feed * scale) / 60.0);
        const zSec = Math.max(useIn ? 0.001 : 0.01, (plunge * scale) / 60.0);
        const jogXy = Math.max(0.01, (rapid * scale) / 60.0);
        const jogZ = Math.max(0.01, (rapid * 0.5 * scale) / 60.0);
        const unitGuard = useIn ? "IF %(25)=1 THEN GOTO UNIT_ERR" : "IF %(25)=0 THEN GOTO UNIT_ERR";
        const lines = [
            "' burin-vec 3D V-Carve Toolpath (ShopBot OpenSBP)",
            `' ${plateMeta}`,
            `' Units: ${uLbl} (enforced at runtime via %(25) guard)`,
            "' Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first",
            "SA",
            unitGuard,
            `MS,${fmtFixed(xySec, sDec)},${fmtFixed(zSec, sDec)}`,
            `JS,${fmtFixed(jogXy, sDec)},${fmtFixed(jogZ, sDec)}`,
            `JZ,${safeS}`,
        ];
        if (spinOn) {
            lines.push("' Replace SO,1,1 with C6 if using ShopBot VFD/dust-interlock spindle macro", `TR,${rpm}`, "SO,1,1", "PAUSE 4");
        }
        for (const seg of passes) {
            const x0s = fmtFixed(seg[0][0] * scale, dec);
            const y0s = fmtFixed(seg[0][1] * scale, dec);
            const z0s = fmtFixed(seg[0][2] * scale, dec);
            lines.push(`J2,${x0s},${y0s}`);
            lines.push(`MZ,${z0s}`);
            let lx = x0s;
            let ly = y0s;
            let lz = z0s;
            for (let i = 1; i < seg.length; i++) {
                const xs = fmtFixed(seg[i][0] * scale, dec);
                const ys = fmtFixed(seg[i][1] * scale, dec);
                const zs = fmtFixed(seg[i][2] * scale, dec);
                if (xs !== lx || ys !== ly || zs !== lz) {
                    lines.push(`M3,${xs},${ys},${zs}`);
                    lx = xs;
                    ly = ys;
                    lz = zs;
                }
            }
            lines.push(`JZ,${safeS}`);
        }
        if (spinOn)
            lines.push("SO,1,0");
        lines.push(`J2,${fmtFixed(0.0, dec)},${fmtFixed(0.0, dec)}`, "END", "UNIT_ERR:", `' ERROR: ShopBot control units do not match ${uLbl} toolpath. Switch units before running.`, "PAUSE", "END");
        return `${lines.join("\n")}\n`;
    }
    const endCode = ctrl === "mach3" ? "M30" : "M2";
    if (passes.length === 0) {
        const hdr = ctrl === "linuxcnc"
            ? "(burin-vec 3D V-Carve Engraving G-Code - LinuxCNC)"
            : ctrl === "mach3"
                ? "(burin-vec 3D V-Carve Engraving G-Code - Mach3/Mach4)"
                : "(burin-vec 3D V-Carve Engraving G-Code)";
        return `${[hdr, `(${plateMeta})`, "(No cuts generated)", useIn ? "G20" : "G21", "G90", "G94", endCode].join("\n")}\n`;
    }
    let lines;
    if (ctrl === "linuxcnc") {
        const g64Tol = useIn ? "0.001" : "0.025";
        lines = [
            "(burin-vec 3D V-Carve Engraving G-Code - LinuxCNC)",
            `(${plateMeta})`,
            "(Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first)",
            useIn ? "G20" : "G21",
            "G90",
            "G17",
            "G94",
            "G40",
            "G49",
            "G80",
            "G54",
            `G64 P${g64Tol}`,
            `G0 Z${safeS}`,
        ];
        if (spinOn)
            lines.push(`M3 S${rpm}`, "G4 P2.0");
    }
    else if (ctrl === "mach3") {
        lines = [
            "(burin-vec 3D V-Carve Engraving G-Code - Mach3/Mach4)",
            `(${plateMeta})`,
            "(Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first)",
            useIn ? "G20" : "G21",
            "G90",
            "G17",
            "G94",
            "G40",
            "G49",
            "G80",
            "G54",
            "G64",
            `G0 Z${safeS}`,
        ];
        if (spinOn) {
            lines.push(`M3 S${rpm}`, "(Spindle spin-up dwell 2s - verify Mach3 G04 Dwell in Seconds mode)", "G4 P2.0");
        }
    }
    else {
        lines = [
            "(burin-vec 3D V-Carve Engraving G-Code)",
            `(${plateMeta})`,
            "(Notice: CSG-simulated toolpath - verify work zero and air-cut or scrap-test first)",
            useIn ? "G20" : "G21",
            "G90",
            "G17",
            "G94",
            "G54",
            `G0 Z${safeS}`,
        ];
        if (spinOn)
            lines.push(`M3 S${rpm}`, "G4 P1.0");
    }
    const plungeS = fmtFixed(plunge * scale, fDec);
    const feedS = fmtFixed(feed * scale, fDec);
    for (const seg of passes) {
        const x0s = fmtFixed(seg[0][0] * scale, dec);
        const y0s = fmtFixed(seg[0][1] * scale, dec);
        const z0s = fmtFixed(seg[0][2] * scale, dec);
        lines.push(`G0 X${x0s} Y${y0s}`);
        lines.push(`G1 Z${z0s} F${plungeS}`);
        let lx = x0s;
        let ly = y0s;
        let lz = z0s;
        let needFeed = true;
        for (let i = 1; i < seg.length; i++) {
            const xs = fmtFixed(seg[i][0] * scale, dec);
            const ys = fmtFixed(seg[i][1] * scale, dec);
            const zs = fmtFixed(seg[i][2] * scale, dec);
            const parts = [];
            if (xs !== lx) {
                parts.push(`X${xs}`);
                lx = xs;
            }
            if (ys !== ly) {
                parts.push(`Y${ys}`);
                ly = ys;
            }
            if (zs !== lz) {
                parts.push(`Z${zs}`);
                lz = zs;
            }
            if (parts.length > 0) {
                if (needFeed) {
                    parts.push(`F${feedS}`);
                    needFeed = false;
                }
                lines.push(`G1 ${parts.join(" ")}`);
            }
        }
        lines.push(`G0 Z${safeS}`);
    }
    if (spinOn)
        lines.push("M5");
    lines.push(`G0 X${fmtFixed(0.0, dec)} Y${fmtFixed(0.0, dec)}`, endCode);
    return `${lines.join("\n")}\n`;
}
export function exportStrokeJson(res, widthScale = 1.0) {
    const ws = cleanPos(widthScale, 1.0);
    const payload = {
        schema: "burin-vec/v1",
        width: res.width,
        height: res.height,
        pitch_px: round2(res.pitchPx),
        stroke_count: res.strokes.length,
        strokes: res.strokes.map((st, idx) => ({
            id: idx,
            layer: st.layer,
            cubics: st.cubics.map((c) => ({
                p0: [round2(c.p0[0]), round2(c.p0[1])],
                p1: [round2(c.p1[0]), round2(c.p1[1])],
                p2: [round2(c.p2[0]), round2(c.p2[1])],
                p3: [round2(c.p3[0]), round2(c.p3[1])],
                w0: round2(Math.max(0.05, safeRad(c.r0) * ws) * 2.0),
                w3: round2(Math.max(0.05, safeRad(c.r3) * ws) * 2.0),
            })),
        })),
    };
    return `${JSON.stringify(payload, null, 2)}\n`;
}
