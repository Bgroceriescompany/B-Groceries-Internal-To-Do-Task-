module.exports = async (req, res) => {
  // This is the Vercel-only entry point, even if system env exposure is disabled.
  process.env.VERCEL = "1";
  const url = new URL(req.url, "http://localhost");
  const expressPath = url.searchParams.get("__express_path");
  url.searchParams.delete("__express_path");
  if (url.pathname === "/api/handler" && expressPath) {
    url.pathname = "/api/" + expressPath;
  }
  req.url = url.pathname + url.search;
  const { app } = await import("../backend/dist/src/app.js");
  app.locals.loadReportFont = () => require("../backend/dist/report-font.cjs");
  return app(req, res);
};
