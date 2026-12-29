// Vercel Serverless Function: POST /api/places
// Searches Kakao Local Keyword API using server-side KAKAO_REST_API_KEY.
function haversineKm(x1, y1, x2, y2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dp = toRad(y2 - y1);
  const dl = toRad(x2 - x1);
  const a =
    Math.sin(dp / 2) ** 2 +
    Math.cos(toRad(y1)) * Math.cos(toRad(y2)) * Math.sin(dl / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const key = (process.env.KAKAO_REST_API_KEY || "").trim();
  if (!key) return res.status(500).json({ ok: false, error: "KAKAO_REST_API_KEY 환경변수가 설정되지 않았습니다." });

  const { query = "", ref_x = null, ref_y = null } = req.body || {};
  const q = String(query).trim();
  if (!q) return res.status(200).json({ ok: true, places: [] });

  try {
    const params = new URLSearchParams({ query: q, size: "6" });
    if (ref_x != null && ref_y != null) {
      params.set("x", String(ref_x));
      params.set("y", String(ref_y));
    }
    const r = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?${params}`, {
      headers: { Authorization: `KakaoAK ${key}` },
    });
    if (!r.ok) {
      const txt = await r.text();
      return res.status(r.status).json({
        ok: false,
        error: r.status === 403
          ? "카카오 개발자 콘솔에서 [카카오맵 / 로컬] 활성화를 ON으로 켜주세요."
          : `장소 검색 오류 (HTTP ${r.status}): ${txt.slice(0, 120)}`,
      });
    }
    const data = await r.json();
    const docs = Array.isArray(data.documents) ? data.documents : [];
    const places = docs.map((d) => {
      const x = parseFloat(d.x);
      const y = parseFloat(d.y);
      const item = {
        name: d.place_name || q,
        address: d.road_address_name || d.address_name || "",
        category: d.category_group_name || "",
        x,
        y,
      };
      if (ref_x != null && ref_y != null) {
        item.distance_km = Math.round(haversineKm(Number(ref_x), Number(ref_y), x, y) * 10) / 10;
      }
      return item;
    });
    if (ref_x != null && ref_y != null) {
      places.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));
    }
    return res.status(200).json({ ok: true, places: places.slice(0, 5) });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "장소 검색 중 오류" });
  }
}
