const reportFont = require("../backend/dist/report-font.cjs");

module.exports = async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const expressPath = url.searchParams.get("__express_path");
  url.searchParams.delete("__express_path");
  if (url.pathname === "/api/handler" && expressPath) {
    url.pathname = "/api/" + expressPath;
  }
  req.url = url.pathname + url.search;
  const { app } = await import("../backend/dist/src/app.js");
  app.locals.reportFont = reportFont;
  return app(req, res);
};
