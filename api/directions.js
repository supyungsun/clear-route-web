// Vercel Serverless Function: POST /api/directions
// Calls Kakao Mobility Directions API in parallel (default + alternatives + 2 perpendicular detour waypoints)
// and returns traffic-state-broken-down routes with exact coordinates for Kakao Maps JS SDK.
function offsetWaypoints(origin, dest) {
  const mx = (origin.x + dest.x) / 2;
  const my = (origin.y + dest.y) / 2;
  const vx = dest.x - origin.x;
  const vy = dest.y - origin.y;
  const dist = Math.hypot(vx, vy);
  if (dist < 0.01) return [];
  const px = -vy / dist;
  const py = vx / dist;
  // Two lateral bands: tight bypass (for inner arterials) + wide bypass (for bridges/highways like Gwangan Bridge)
  const nearShift = Math.max(0.012, Math.min(0.045, dist * 0.22));
  const farShift = Math.max(0.026, Math.min(0.095, dist * 0.45));
  return [
    { name: "좌측 우회", x: Number((mx + px * nearShift).toFixed(6)), y: Number((my + py * nearShift).toFixed(6)) },
    { name: "우측 우회", x: Number((mx - px * nearShift).toFixed(6)), y: Number((my - py * nearShift).toFixed(6)) },
    { name: "좌측 광역 우회", x: Number((mx + px * farShift).toFixed(6)), y: Number((my + py * farShift).toFixed(6)) },
    { name: "우측 광역 우회", x: Number((mx - px * farShift).toFixed(6)), y: Number((my - py * farShift).toFixed(6)) },
  ];
}

const EXPRESS_RE = /고속도로|도시고속|순환도로|외곽순환|대교|고가|터널|지하차도|번영로|올림픽대로|강변북로|동부간선|서부간선|북부간선|내부순환|경부고속|남해고속|중앙고속|영동고속|중부고속|수도권제|제2경인|경인고속|부산외곽|동서고가로|광안대교|부산항대교|거가대교|남항대교|을숙도대교|신호대교|산성터널|수정산터널|황령터널|백양터널|만덕터널|장산터널|IC|JC/i;

function isExpressRoad(name, speedKmh, distM) {
  if (name && EXPRESS_RE.test(name)) return true;
  if (speedKmh >= 55 && distM >= 250) return true;
  return false;
}

function computeComfortScore(rt, wJ, wD, wS) {
  const sp = rt.traffic_split;
  if (sp && sp.express && sp.surface) {
    const ex = sp.express;
    const sf = sp.surface;
    // Continuous-flow (signal-free) congestion is rolling, not full stop-and-go
    const exSlowW = 1 + (wS - 1) * 0.55;
    const exDelayW = 1 + (wD - 1) * 0.55;
    const exJamW = 1 + (wJ - 1) * 0.55;
    const expressCost =
      ex.clear_s / 60 +
      (ex.unknown_s / 60) * 1.0 +
      (ex.slow_s / 60) * exSlowW +
      (ex.delay_s / 60) * exDelayW +
      (ex.jam_s / 60) * exJamW;
    // Surface streets get full congestion penalties + cautious weight on unknown segments
    const surfaceCost =
      sf.clear_s / 60 +
      (sf.unknown_s / 60) * 1.45 +
      (sf.slow_s / 60) * wS +
      (sf.delay_s / 60) * wD +
      (sf.jam_s / 60) * wJ;
    const turnPenalty = Number(rt.signal_penalty_min || 0);
    return expressCost + surfaceCost + turnPenalty;
  }
  const t = rt.traffic || {};
  return (
    (t.clear_s || 0) / 60 +
    ((t.unknown_s || 0) / 60) * 1.35 +
    ((t.slow_s || 0) / 60) * wS +
    ((t.delay_s || 0) / 60) * wD +
    ((t.jam_s || 0) / 60) * wJ
  );
}

function parseRoute(rObj, origin, dest, sourceTag, waypoints) {
  const summary = rObj.summary || {};
  const distance_m = Math.round(summary.distance || 0);
  const duration_s = Math.round(summary.duration || 0);
  const toll_won = Math.round((summary.fare && summary.fare.toll) || 0);
  const traffic = { clear_s: 0, slow_s: 0, delay_s: 0, jam_s: 0, unknown_s: 0 };
  const traffic_split = {
    express: { clear_s: 0, slow_s: 0, delay_s: 0, jam_s: 0, unknown_s: 0 },
    surface: { clear_s: 0, slow_s: 0, delay_s: 0, jam_s: 0, unknown_s: 0 },
  };
  const congestedRoads = [];
  const segments = [];
  let express_s = 0;

  let left_turns = 0;
  let right_turns = 0;
  let u_turns = 0;

  for (const sec of rObj.sections || []) {
    for (const road of sec.roads || []) {
      const dur = Math.round(road.duration || 0);
      const distM = Number(road.distance || 0);
      const speedKmh = Number(road.traffic_speed || 0);
      const st = Number(road.traffic_state || 0);
      const name = String(road.name || "").trim();
      const express = isExpressRoad(name, speedKmh, distM);
      if (express) express_s += dur;
      const bucket = express ? traffic_split.express : traffic_split.surface;

      const vtx = road.vertexes || [];
      if (vtx.length >= 4) {
        const pts = [];
        for (let i = 0; i < vtx.length; i += 2) {
          pts.push([Number(vtx[i]), Number(vtx[i + 1])]);
        }
        const normSt = st === 6 ? 1 : st;
        const lastSeg = segments[segments.length - 1];
        if (lastSeg && lastSeg.state === normSt) {
          lastSeg.pts.push(...pts.slice(1));
        } else {
          segments.push({ state: normSt, pts });
        }
      }
      if (st === 4) {
        traffic.clear_s += dur;
        bucket.clear_s += dur;
      } else if (st === 3) {
        traffic.slow_s += dur;
        bucket.slow_s += dur;
      } else if (st === 2) {
        traffic.delay_s += dur;
        bucket.delay_s += dur;
        if (name && congestedRoads.length < 3 && !congestedRoads.includes(name)) congestedRoads.push(name);
      } else if (st === 1 || st === 6) {
        traffic.jam_s += dur;
        bucket.jam_s += dur;
        if (name && congestedRoads.length < 3 && !congestedRoads.includes(name)) congestedRoads.push(name);
      } else {
        traffic.unknown_s += dur;
        bucket.unknown_s += dur;
      }
    }

    for (const g of sec.guides || []) {
      const tp = Number(g.type);
      if (tp === 1 || (tp >= 24 && tp <= 28)) left_turns++;
      else if (tp === 2 || (tp >= 18 && tp <= 22)) right_turns++;
      else if (tp === 3 || tp === 23 || tp === 35 || tp === 75) u_turns++;
    }
  }

  const accounted = traffic.clear_s + traffic.slow_s + traffic.delay_s + traffic.jam_s + traffic.unknown_s;
  if (accounted === 0 && duration_s > 0) {
    traffic.unknown_s = duration_s;
    traffic_split.surface.unknown_s = duration_s;
  } else if (duration_s > accounted) {
    const gap = duration_s - accounted;
    traffic.unknown_s += gap;
    traffic_split.surface.unknown_s += gap;
  }

  const turn_count = left_turns + right_turns + u_turns;
  const signal_penalty_min = Number((left_turns * 0.65 + u_turns * 1.2 + right_turns * 0.25).toFixed(2));
  const express_pct = Math.round((express_s / Math.max(duration_s, 1)) * 100);

  const avg_speed_kmh = Number(((distance_m / 1000) / Math.max(duration_s / 3600, 0.01)).toFixed(1));
  const summary_note = congestedRoads.length
    ? `지체·정체: ${congestedRoads.join(", ")}`
    : traffic.jam_s + traffic.delay_s === 0
      ? "정체 없는 구간 위주"
      : "일부 서행 구간 포함";

  // Detect artificial U-turn / back-and-forth hairpin on a blind-probe route.
  // A real detour flows forward through the probe waypoint; a bogus one drives out
  // to the probe point (or a far junction) and then straight back along the same road.
  let is_uturn_spike = false;
  const secs = rObj.sections || [];
  const approxDistM = (p, q) => {
    const dx = (p[0] - q[0]) * 111320 * Math.cos(((p[1] + q[1]) / 2) * (Math.PI / 180));
    const dy = (p[1] - q[1]) * 110540;
    return Math.hypot(dx, dy);
  };
  // 1) Waypoint-pivot check: incoming leg (sections[0]) tail vs outgoing leg (sections[1]) head.
  if (waypoints.length && secs.length >= 2) {
    const legPts = (sec) => {
      const out = [];
      for (const road of sec.roads || []) {
        const vtx = road.vertexes || [];
        for (let i = 0; i < vtx.length; i += 2) {
          out.push([Number(vtx[i]), Number(vtx[i + 1])]);
        }
      }
      return out;
    };
    const a = legPts(secs[0]);
    const b = legPts(secs[1]);
    if (a.length >= 4 && b.length >= 4) {
      // Walk back ~450m from end of leg 0, and forward ~450m from start of leg 1
      const pivot = a[a.length - 1];
      let back = a[0];
      for (let i = a.length - 2; i >= 0; i--) {
        if (approxDistM(a[i], pivot) >= 450) { back = a[i]; break; }
      }
      let fwd = b[b.length - 1];
      for (let i = 1; i < b.length; i++) {
        if (approxDistM(b[i], pivot) >= 450) { fwd = b[i]; break; }
      }
      // 1a) Direction reversal check (dot product of incoming vs outgoing unit vectors)
      const v1x = pivot[0] - back[0], v1y = pivot[1] - back[1];
      const v2x = fwd[0] - pivot[0], v2y = fwd[1] - pivot[1];
      const n1 = Math.hypot(v1x, v1y), n2 = Math.hypot(v2x, v2y);
      if (n1 > 1e-6 && n2 > 1e-6) {
        const cos = (v1x * v2x + v1y * v2y) / (n1 * n2);
        // cos < -0.5 means > 120 deg turn (sharp backtrack/hairpin)
        if (cos < -0.5) is_uturn_spike = true;
      }
      // 1b) Parallel backtrack check: if the outgoing point ~450m–1km away lies right next to the incoming leg
      if (!is_uturn_spike && approxDistM(back, fwd) < 220) {
        is_uturn_spike = true;
      }
    }
  }
  // 2) Whole-route backtrack check: the U-turn often happens far from the probe waypoint
  //    (e.g. drive over a bridge, U-turn at a far neighbourhood, come straight back).
  //    Flag any point pair that is close in space (< 60m) but far apart along the route
  //    (>= 400m), travelled in opposite directions (cos < -0.5), and either
  //    - loops back >= 1.5km along the route, or
  //    - is a spur that leaves and returns across the probe waypoint.
  //    Smooth forward-flowing detours never revisit the same spot in reverse.
  if (!is_uturn_spike && waypoints.length) {
    const pts = [];
    for (const sec of secs) {
      for (const road of sec.roads || []) {
        const vtx = road.vertexes || [];
        for (let i = 0; i + 1 < vtx.length; i += 2) {
          pts.push([Number(vtx[i]), Number(vtx[i + 1])]);
        }
      }
    }
    const n = pts.length;
    if (n >= 8) {
      // Cumulative distance along the route
      const cum = new Array(n);
      cum[0] = 0;
      for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + approxDistM(pts[i - 1], pts[i]);
      // Where the probe waypoint sits along the route
      const wp = waypoints[0];
      const wpPt = [Number(wp.x), Number(wp.y)];
      let wpCum = -1, wpBest = Infinity;
      for (let i = 0; i < n; i++) {
        const d = approxDistM(pts[i], wpPt);
        if (d < wpBest) { wpBest = d; wpCum = cum[i]; }
      }
      // Unit travel direction at each vertex, measured over a ~160m window
      const dirs = new Array(n);
      let lo = 0, hi = 0;
      for (let i = 0; i < n; i++) {
        while (lo < i && cum[i] - cum[lo] > 80) lo++;
        while (hi < n - 1 && cum[hi] - cum[i] < 80) hi++;
        const vx = pts[hi][0] - pts[lo][0], vy = pts[hi][1] - pts[lo][1];
        const len = Math.hypot(vx, vy);
        dirs[i] = len > 1e-9 ? [vx / len, vy / len] : null;
      }
      // Spatial hash (~110m cells) of vertices already visited
      const CELL = 0.001;
      const grid = new Map();
      for (let j = 0; j < n && !is_uturn_spike; j++) {
        const cx = Math.floor(pts[j][0] / CELL), cy = Math.floor(pts[j][1] / CELL);
        for (let dx = -1; dx <= 1 && !is_uturn_spike; dx++) {
          for (let dy = -1; dy <= 1 && !is_uturn_spike; dy++) {
            const bucket = grid.get((cx + dx) + "," + (cy + dy));
            if (!bucket) continue;
            for (const i of bucket) {
              const back = cum[j] - cum[i]; // how far back along the route this spot was visited
              if (back < 400) continue;
              if (approxDistM(pts[i], pts[j]) > 60) continue;
              const a = dirs[i], b = dirs[j];
              if (!a || !b || a[0] * b[0] + a[1] * b[1] >= -0.5) continue;
              const spansWp = wpCum >= cum[i] && wpCum <= cum[j];
              if (back >= 1500 || spansWp) {
                is_uturn_spike = true;
                break;
              }
            }
          }
        }
        const ck = cx + "," + cy;
        if (!grid.has(ck)) grid.set(ck, []);
        grid.get(ck).push(j);
      }
    }
  }

  return {
    distance_m,
    duration_s,
    toll_won,
    avg_speed_kmh,
    traffic,
    traffic_split,
    express_pct,
    turn_count,
    left_turns,
    right_turns,
    u_turns,
    signal_penalty_min,
    summary_note,
    source_tag: sourceTag,
    waypoints,
    origin,
    destination: dest,
    segments,
    is_uturn_spike,
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const key = (process.env.KAKAO_REST_API_KEY || "").trim();
  if (!key) return res.status(500).json({ ok: false, error: "KAKAO_REST_API_KEY 환경변수가 설정되지 않았습니다." });

  const { origin, destination, penalty_jam = 3.0, penalty_delay = 2.0, penalty_slow = 1.3 } = req.body || {};
  if (!origin?.x || !origin?.y || !destination?.x || !destination?.y) {
    return res.status(400).json({ ok: false, error: "출발지와 목적지 좌표가 필요합니다." });
  }

  const baseUrl = "https://apis-navi.kakaomobility.com/v1/directions";
  const headers = { Authorization: `KakaoAK ${key}` };

  const callDir = async (tag, wps, priority) => {
    const params = new URLSearchParams({
      origin: `${origin.x},${origin.y},name=${origin.name || "출발"}`,
      destination: `${destination.x},${destination.y},name=${destination.name || "도착"}`,
      priority,
      alternatives: wps.length ? "false" : "true",
      summary: "false",
    });
    if (wps.length) params.set("waypoints", wps.map((w) => `${w.x},${w.y}`).join("|"));
    const r = await fetch(`${baseUrl}?${params}`, { headers });
    if (!r.ok) return { tag, wps, ok: false, status: r.status, routes: [] };
    const data = await r.json();
    return { tag, wps, ok: true, routes: Array.isArray(data.routes) ? data.routes : [] };
  };

  try {
    const wps = offsetWaypoints(origin, destination);
    const results = await Promise.all([
      callDir("기본 추천", [], "RECOMMEND"),
      callDir("최단시간", [], "TIME"),
      ...wps.map((wp) => callDir(wp.name, [wp], "TIME")),
    ]);

    const seen = new Set();
    const parsed = [];
    for (const group of results) {
      if (!group.ok) continue;
      group.routes.forEach((rt, idx) => {
        if (rt.result_code !== 0) return;
        const labelTag = group.wps.length ? group.tag : idx === 0 ? group.tag : `${group.tag} 대안`;
        const p = parseRoute(rt, origin, destination, labelTag, group.wps);
        const fp = `${Math.round(p.distance_m / 400)}:${Math.round(p.duration_s / 60)}`;
        if (seen.has(fp)) return;
        seen.add(fp);
        parsed.push(p);
      });
    }

    if (!parsed.length) {
      return res.status(400).json({ ok: false, error: "조건에 맞는 경로를 찾지 못했습니다." });
    }

    // Never filter by distance — even a 10x detour stays if it flows forward and is smooth.
    // Drop only junk blind-probe routes:
    // 1) U-turn / back-and-forth hairpin spike at the artificial waypoint
    // 2) noticeably slower (> 1.35x fastest) AND mostly unknown traffic (> 30%)
    // 3) much slower (> 1.8x fastest) AND almost zero smooth road (clear < 10%)
    const minDur = Math.min(...parsed.map((p) => p.duration_s));
    const cleaned = parsed.filter((p) => {
      if (!p.waypoints.length) return true;
      if (p.is_uturn_spike) return false;
      const total = Math.max(p.duration_s, 1);
      const unkRatio = (p.traffic.unknown_s || 0) / total;
      const clearRatio = (p.traffic.clear_s || 0) / total;
      if (p.duration_s > minDur * 1.35 && unkRatio > 0.30) return false;
      if (p.duration_s > minDur * 1.80 && clearRatio < 0.10) return false;
      return true;
    });
    const finalRoutes = cleaned.length ? cleaned : parsed;

    const wJ = Number(penalty_jam), wD = Number(penalty_delay), wS = Number(penalty_slow);
    const scored = finalRoutes.map((rt, i) => {
      const t = rt.traffic;
      const score = computeComfortScore(rt, wJ, wD, wS);
      const total = Math.max(rt.duration_s, 1);
      return {
        ...rt,
        waypoints: [], // Never expose internal probe waypoints so no client draws bogus mid-route pins
        id: `live-${i}`,
        score: Math.round(score * 10) / 10,
        clear_pct: Math.round((t.clear_s / total) * 100),
        congested_pct: Math.round(((t.jam_s + t.delay_s) / total) * 100),
      };
    });

    scored.sort((a, b) => a.score - b.score);
    const fastest = scored.reduce((m, r) => (r.duration_s < m.duration_s ? r : m), scored[0]);
    const cleanest = scored.reduce((m, r) => ((r.traffic.jam_s + r.traffic.delay_s + r.traffic.slow_s) < (m.traffic.jam_s + m.traffic.delay_s + m.traffic.slow_s) ? r : m), scored[0]);
    scored.forEach((rt) => {
      const tags = [];
      if (rt.id === fastest.id) tags.push("최단시간");
      if (rt.id === cleanest.id) tags.push("덜 막힘");
      rt.label = tags.length ? `${rt.source_tag} · ${tags.join(" · ")}` : rt.source_tag;
    });

    return res.status(200).json({ ok: true, routes: scored, origin, destination });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "길찾기 조회 중 오류" });
  }
}
