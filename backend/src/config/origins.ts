function normalizeOrigin(value: string, bareHost = false) {
  try {
    const text = value.trim();
    if (!text) return null;
    const url = new URL(
      bareHost && !text.includes("://") ? `https://${text}` : text,
    );
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function createOriginPolicy(config: {
  corsOrigins: string;
  onVercel: boolean;
  vercelHosts?: (string | undefined)[];
}) {
  const configured = config.corsOrigins
    .split(",")
    .map((value) => normalizeOrigin(value));
  if (config.onVercel)
    configured.push(
      ...(config.vercelHosts ?? []).map((value) =>
        value ? normalizeOrigin(value, true) : null,
      ),
    );
  const origins = [
    ...new Set(configured.filter((value): value is string => value !== null)),
  ];
  const allowed = new Set(origins);
  return {
    origins,
    isAllowedOrigin(origin: string | undefined, requestHost?: string) {
      if (!origin) return true; // Non-browser clients do not send Origin.
      const normalized = normalizeOrigin(origin);
      if (!normalized) return false;
      if (allowed.has(normalized)) return true;
      // Vercel routes Host to this deployment. Do not trust forwarded-host or a domain suffix wildcard.
      return (
        config.onVercel &&
        normalized.startsWith("https://") &&
        !!requestHost &&
        normalized === normalizeOrigin(requestHost, true)
      );
    },
  };
}
