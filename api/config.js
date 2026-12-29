// Vercel Serverless Function: GET /api/config
// Exposes ONLY the public Kakao JavaScript SDK key (never the REST API key).
export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    kakaoJsKey: process.env.KAKAO_JS_KEY || "",
    hasRestKey: Boolean(process.env.KAKAO_REST_API_KEY),
  });
}
