/** @type {import('next').NextConfig} */
const backend = process.env.BACKEND_URL || "http://localhost:4100";

const nextConfig = {
  reactStrictMode: true,
  // All /api calls are proxied to the Express backend, so the auth cookie is same-origin.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backend}/api/:path*` }];
  },
  images: { unoptimized: true },
  experimental: {
    // vendor stock files go through the /api proxy: Next cuts bodies at 10 MB by default (the backend takes 40 MB)
    middlewareClientMaxBodySize: "45mb",
    // and gives up on the backend after 30 s, while a large sheet import can take minutes
    proxyTimeout: 10 * 60_000,
  },
};

export default nextConfig;
