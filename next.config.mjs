/** @type {import('next').NextConfig} */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // fontkit loads data files from disk at start-up, so it must stay an external package; the template PDF and fonts are traced into the application routes.
  serverExternalPackages: ["fontkit"],
  outputFileTracingIncludes: { "/api/applications/**/*": ["./public/documents/**/*", "./src/lib/applications/assets/**/*", "./node_modules/fontkit/**/*"] },
  eslint: { ignoreDuringBuilds: false },
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};
export default nextConfig;
