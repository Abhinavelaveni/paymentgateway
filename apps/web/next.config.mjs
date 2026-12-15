const nextConfig = {
  poweredByHeader: false,
  // Route handlers cannot upgrade, so the checkout WebSocket is proxied by Next itself.
  async rewrites() {
    const api = (process.env.PAYMENT_API_URL || "http://127.0.0.1:6100").replace(/\/+$/, "");
    return { beforeFiles: [{ source: "/HPG.js", destination: "/hpg.js" }, { source: "/api/v1/checkout/:id/ws", destination: `${api}/api/v1/checkout/:id/ws` }, { source: "/api/v1/observers/ws", destination: `${api}/api/v1/observers/ws` }] };
  },
  async headers() {
    return [
      {
        // The checkout page's framing policy is set per request in src/proxy.ts so it follows
        // CHECKOUT_FRAME_ANCESTORS / HPG_MODE at runtime instead of at build time.
        source: "/admin/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
