// Vercel Serverless Function: POST /api/places
// Searches Kakao Local Keyword + Address APIs in parallel using server-side KAKAO_REST_API_KEY.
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

function normalizeText(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, "");
}

function pickBestPlace(places, query, hasRef) {
  if (!places.length) return null;
  const nq = normalizeText(query);

  // 1) Address results take priority when the user entered an address
  const addrHits = places.filter((p) => p.is_address);
  if (addrHits.length) return addrHits[0];

  // 2) Exact keyword match (if multiple, closest one wins when ref exists)
  const exactHits = places.filter((p) => normalizeText(p.name) === nq);
  if (exactHits.length) {
    if (hasRef) {
      exactHits.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));
    }
    return exactHits[0];
  }

  // 3) Closest place when reference coordinates exist, else first result
  const sorted = [...places];
  if (hasRef) {
    sorted.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));
  }
  return sorted[0];
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const key = (process.env.KAKAO_REST_API_KEY || "").trim();
  if (!key) return res.status(500).json({ ok: false, error: "KAKAO_REST_API_KEY 환경변수가 설정되지 않았습니다." });

  const { query = "", ref_x = null, ref_y = null } = req.body || {};
  const q = String(query).trim();
  if (!q) return res.status(200).json({ ok: true, places: [], best: null });

  const hasRef = ref_x != null && ref_y != null;
  const headers = { Authorization: `KakaoAK ${key}` };

  try {
    const kwParams = new URLSearchParams({ query: q, size: "15" });
    if (hasRef) {
      kwParams.set("x", String(ref_x));
      kwParams.set("y", String(ref_y));
    }
    const addrParams = new URLSearchParams({ query: q, size: "5" });

    const [kwRes, addrRes] = await Promise.all([
      fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?${kwParams}`, { headers }),
      fetch(`https://dapi.kakao.com/v2/local/search/address.json?${addrParams}`, { headers }),
    ]);

    if (!kwRes.ok && !addrRes.ok) {
      const txt = await kwRes.text();
      return res.status(kwRes.status).json({
        ok: false,
        error: kwRes.status === 403
          ? "카카오 개발자 콘솔에서 [카카오맵 / 로컬] 활성화를 ON으로 켜주세요."
          : `장소 검색 오류 (HTTP ${kwRes.status}): ${txt.slice(0, 120)}`,
      });
    }

    const kwData = kwRes.ok ? await kwRes.json() : { documents: [] };
    const addrData = addrRes.ok ? await addrRes.json() : { documents: [] };

    const addrPlaces = (Array.isArray(addrData.documents) ? addrData.documents : []).map((d) => {
      const x = parseFloat(d.x);
      const y = parseFloat(d.y);
      const road = d.road_address?.address_name || "";
      const jibun = d.address?.address_name || d.address_name || "";
      const display = road || jibun || q;
      const item = {
        name: display,
        address: road && jibun && road !== jibun ? jibun : (d.address_name || ""),
        category: "주소",
        is_address: true,
        x,
        y,
      };
      if (hasRef) {
        item.distance_km = Math.round(haversineKm(Number(ref_x), Number(ref_y), x, y) * 10) / 10;
      }
      return item;
    });

    const kwPlaces = (Array.isArray(kwData.documents) ? kwData.documents : []).map((d) => {
      const x = parseFloat(d.x);
      const y = parseFloat(d.y);
      const item = {
        name: d.place_name || q,
        address: d.road_address_name || d.address_name || "",
        category: d.category_group_name || "",
        is_address: false,
        x,
        y,
      };
      if (hasRef) {
        item.distance_km = Math.round(haversineKm(Number(ref_x), Number(ref_y), x, y) * 10) / 10;
      }
      return item;
    });

    const allPlaces = [...addrPlaces, ...kwPlaces];
    const best = pickBestPlace(allPlaces, q, hasRef);

    // Dropdown order: address matches first, then keyword matches sorted by distance when ref exists
    if (hasRef) {
      kwPlaces.sort((a, b) => (a.distance_km ?? 99999) - (b.distance_km ?? 99999));
    }
    const mergedDropdown = [...addrPlaces, ...kwPlaces].slice(0, 5);

    return res.status(200).json({ ok: true, places: mergedDropdown, best });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "장소 검색 중 오류" });
  }
}
